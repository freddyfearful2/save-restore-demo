// The simulated "server". Every write goes: validate -> canonicalise -> hash -> compress -> store.
// The DB only ever contains data set versions (and saves) that already passed validation.
import { DATA_FILES } from '../engine/config.js';
import { canonicalJSON, canonicalize } from '../util/canonical.js';
import { sha256 } from '../util/sha256.js';
import { parseFiles, validateDataSet } from '../data/validate.js';
import { gzip, gunzip } from './compress.js';
import { compileRules } from '../engine/rules.js';
import { validateSave, saveGame } from '../engine/save.js';

export class ServerError extends Error {
  constructor(code, message, errors = []) {
    super(message);
    this.name = 'ServerError';
    this.code = code;
    this.errors = errors;
  }
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function createServer(db, { now = () => new Date().toISOString() } = {}) {
  const blobCache = new Map(); // hash -> parsed object (decompressed once)

  async function readBlob(hash) {
    if (blobCache.has(hash)) return blobCache.get(hash);
    const row = db.getFile(hash);
    if (!row) throw new ServerError('MISSING_BLOB', `file blob ${hash} not found`);
    const text = await gunzip(row.content);
    if (sha256(text) !== hash) throw new ServerError('CORRUPT_BLOB', `file blob ${hash} failed its hash check`);
    const obj = JSON.parse(text);
    blobCache.set(hash, obj);
    return obj;
  }

  function requireVersion(id) {
    const v = db.getVersion(id);
    if (!v) throw new ServerError('NO_VERSION', `version ${id} not found`);
    return v;
  }

  /**
   * Store a new immutable version of `account/name`.
   * `files` may be objects or JSON text. `parent` must be the current head (optimistic concurrency).
   * Returns { ok:true, version, stats } or { ok:false, errors }.
   */
  async function commit({ account, name, parent = null, message, files, _parentOverride = false, _createdAt = null }) {
    if (!NAME_RE.test(account || '') || !NAME_RE.test(name || '')) {
      throw new ServerError('BAD_NAME', 'account and data set names must match ' + NAME_RE);
    }
    const ds = db.getDataSet(account, name);
    const head = ds ? ds.head_version : null;
    if (!_parentOverride && parent !== head) {
      throw new ServerError('STALE_PARENT', `data set ${account}/${name} has moved on (head is ${head}); reload and try again`);
    }
    const parsed = parseFiles(files);
    if (parsed.errors.length) return { ok: false, errors: parsed.errors };
    const v = validateDataSet(parsed.files);
    if (!v.ok) return { ok: false, errors: v.errors };

    const stats = { newBlobs: 0, reusedBlobs: 0, rawBytes: 0, storedBytes: 0 };
    const fileHashes = {};
    for (const fname of DATA_FILES) {
      const text = canonicalJSON(parsed.files[fname], true);
      const hash = sha256(text);
      fileHashes[fname] = hash;
      if (db.hasFile(hash)) { stats.reusedBlobs++; continue; }
      const content = await gzip(text);
      const raw = new TextEncoder().encode(text).length;
      db.insertFile({ hash, content, raw_size: raw, stored_size: content.length });
      stats.newBlobs++;
      stats.rawBytes += raw;
      stats.storedBytes += content.length;
    }
    const contentHash = sha256(canonicalJSON(fileHashes));
    if (parent && requireVersion(parent).content_hash === contentHash) {
      throw new ServerError('NO_CHANGES', 'nothing changed compared to the parent version');
    }
    const row = {
      owner_account: account,
      data_set: name,
      parent_version: parent,
      created_at: _createdAt || now(), // _createdAt is only used by the demo seed for stable ids
      message: String(message || '').slice(0, 200) || '(no message)',
      files: fileHashes,
      content_hash: contentHash,
    };
    row.id = sha256(canonicalJSON(row));
    db.insertVersion(row);
    db.upsertDataSet({ owner_account: account, name, head_version: row.id, forked_from: ds ? ds.forked_from : null });
    db.flush();
    return { ok: true, version: db.getVersion(row.id), stats };
  }

  /** Parsed file objects of a version. */
  async function loadFiles(versionId) {
    const v = requireVersion(versionId);
    const out = {};
    for (const [fname, hash] of Object.entries(v.files)) out[fname] = await readBlob(hash);
    return JSON.parse(JSON.stringify(out));
  }

  /** Everything a game needs to start pinned to an exact version. */
  async function loadForGame(versionId) {
    const v = requireVersion(versionId);
    const files = await loadFiles(versionId);
    return {
      rules: compileRules(files),
      dataRef: { owner: v.owner_account, name: v.data_set, versionId: v.id, contentHash: v.content_hash },
    };
  }

  /** Versions from head back to the root (follows parents across forks). */
  function history(owner, name, limit = 200) {
    const ds = db.getDataSet(owner, name);
    const out = [];
    let id = ds ? ds.head_version : null;
    while (id && out.length < limit) {
      const v = requireVersion(id);
      out.push(v);
      id = v.parent_version;
    }
    return out;
  }

  /** Per-file + per-key diff between two versions. */
  async function diff(fromId, toId) {
    const a = requireVersion(fromId);
    const b = requireVersion(toId);
    const files = [];
    for (const fname of DATA_FILES) {
      if (a.files[fname] === b.files[fname]) { files.push({ file: fname, status: 'unchanged', changes: [] }); continue; }
      const changes = [];
      diffValues(await readBlob(a.files[fname]), await readBlob(b.files[fname]), '', changes);
      files.push({ file: fname, status: 'changed', changes });
    }
    return { from: a.id, to: b.id, files };
  }

  /** New version on top of head whose files equal an older snapshot. */
  async function revert({ account, name, target, message }) {
    const ds = db.getDataSet(account, name);
    if (!ds) throw new ServerError('NO_DATASET', `no data set ${account}/${name}`);
    const t = requireVersion(target);
    return commit({
      account, name, parent: ds.head_version,
      message: message || `Revert to ${t.id.slice(0, 10)} ("${t.message}")`,
      files: await loadFiles(target),
    });
  }

  /**
   * Fork someone's data set (at a version) into `account/newName`. Like a git branch: the new data set's
   * head points at the same immutable version, so no files or versions are copied.
   */
  function fork({ account, fromOwner, fromName, versionId, name }) {
    if (!NAME_RE.test(account || '') || !NAME_RE.test(name || '')) throw new ServerError('BAD_NAME', 'bad name');
    if (db.getDataSet(account, name)) throw new ServerError('EXISTS', `${account}/${name} already exists`);
    const src = db.getDataSet(fromOwner, fromName);
    if (!src) throw new ServerError('NO_DATASET', `no data set ${fromOwner}/${fromName}`);
    const v = requireVersion(versionId || src.head_version);
    db.upsertDataSet({ owner_account: account, name, head_version: v.id, forked_from: { owner: fromOwner, name: fromName, version: v.id } });
    db.flush();
    return db.getDataSet(account, name);
  }

  function stats() {
    let rawBytes = 0;
    let storedBytes = 0;
    for (const f of db.data_files.values()) { rawBytes += f.raw_size; storedBytes += f.stored_size; }
    let naiveBytes = 0;
    let fileRefs = 0;
    for (const v of db.data_versions.values()) {
      for (const h of Object.values(v.files)) { naiveBytes += db.getFile(h).raw_size; fileRefs++; }
    }
    let saveRaw = 0;
    let saveStored = 0;
    for (const s of db.saves.values()) { saveRaw += s.raw_size; saveStored += s.stored_size; }
    return {
      versions: db.data_versions.size,
      dataSets: db.data_sets.size,
      fileRefs, // how many (version, file) pairs exist
      blobs: db.data_files.size, // how many distinct file contents are actually stored
      naiveBytes, // bytes if every version stored every file uncompressed
      rawBytes, // bytes of distinct files, uncompressed
      storedBytes, // bytes actually stored (distinct + gzip)
      savedBytes: naiveBytes - storedBytes,
      saves: db.saves.size,
      saveRaw,
      saveStored,
    };
  }

  // ----- game saves (validated against the save's own data version, then gzip'd) -----

  async function putSave({ account, slot, save }) {
    if (!NAME_RE.test(slot || '')) throw new ServerError('BAD_NAME', 'slot names must match ' + NAME_RE);
    const v = db.getVersion(save && save.dataSet && save.dataSet.versionId);
    if (!v) throw new ServerError('NO_VERSION', 'the save refers to an unknown data set version');
    const rules = compileRules(await loadFiles(v.id));
    const check = validateSave(save, rules);
    if (!check.ok) return { ok: false, errors: check.errors };
    const text = JSON.stringify(save);
    const content = await gzip(text);
    const row = {
      owner_account: account, slot, created_at: save.savedAt, tick: save.state.tick,
      state_hash: sha256(canonicalJSON(save.state)), // same value as stateHash(state)
      data: save.dataSet, raw_size: new TextEncoder().encode(text).length, stored_size: content.length, content,
    };
    db.putSave(row);
    db.flush();
    return { ok: true, row };
  }

  async function getSave(account, slot) {
    const row = db.getSave(account, slot);
    if (!row) throw new ServerError('NO_SAVE', `no save '${slot}'`);
    return JSON.parse(await gunzip(row.content));
  }

  return {
    db, commit, loadFiles, loadForGame, history, diff, revert, fork, stats, putSave, getSave,
    getVersion: (id) => db.getVersion(id),
    listDataSets: (owner) => db.listDataSets(owner),
    listSaves: (account) => db.listSaves(account),
    deleteSave: (account, slot) => { db.deleteSave(account, slot); db.flush(); },
    saveGame,
  };
}

function diffValues(a, b, path, out) {
  if (JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b))) return;
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (isObj(a) && isObj(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (!(k in a)) out.push({ path: `${path}/${k}`, kind: 'added', to: b[k] });
      else if (!(k in b)) out.push({ path: `${path}/${k}`, kind: 'removed', from: a[k] });
      else diffValues(a[k], b[k], `${path}/${k}`, out);
    }
  } else if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (i >= a.length) out.push({ path: `${path}/${i}`, kind: 'added', to: b[i] });
      else if (i >= b.length) out.push({ path: `${path}/${i}`, kind: 'removed', from: a[i] });
      else diffValues(a[i], b[i], `${path}/${i}`, out);
    }
  } else {
    out.push({ path: path || '/', kind: 'changed', from: a, to: b });
  }
}
