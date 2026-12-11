// A tiny simulated database. Tables:
//   data_files    (hash PRIMARY KEY, content, raw_size, stored_size)   -- each distinct file stored once (gzip)
//   data_versions (id PRIMARY KEY, owner_account, data_set, parent_version, created_at, message,
//                  files: {fileName: hash}, content_hash)                -- immutable snapshots
//   data_sets     (owner_account + name PRIMARY KEY, head_version, forked_from) -- named "branches"
//   saves         (owner_account + slot PRIMARY KEY, created_at, raw_size, stored_size, content) -- game saves (gzip)
// Rows live in Maps; an optional `persist` adapter ({ load(): string|null, save(string) }) serialises
// everything to text (localStorage in the browser). Nothing here validates: that is the server's job.
import { toBase64, fromBase64 } from './compress.js';

export class MemoryDB {
  constructor({ persist = null } = {}) {
    this.persist = persist;
    this.data_files = new Map();
    this.data_versions = new Map();
    this.data_sets = new Map();
    this.saves = new Map();
    if (persist) this.load();
  }

  static setKey(owner, name) { return `${owner}/${name}`; }

  // data_files
  hasFile(hash) { return this.data_files.has(hash); }
  getFile(hash) { return this.data_files.get(hash) || null; }
  insertFile(row) {
    if (this.data_files.has(row.hash)) return false; // content-addressed: duplicate insert is a no-op
    this.data_files.set(row.hash, Object.freeze({ ...row }));
    return true;
  }

  // data_versions
  getVersion(id) { return this.data_versions.get(id) || null; }
  insertVersion(row) {
    if (this.data_versions.has(row.id)) throw new Error(`version ${row.id} already exists`);
    this.data_versions.set(row.id, Object.freeze({ ...row, files: Object.freeze({ ...row.files }) }));
  }

  // data_sets
  getDataSet(owner, name) { return this.data_sets.get(MemoryDB.setKey(owner, name)) || null; }
  upsertDataSet(row) { this.data_sets.set(MemoryDB.setKey(row.owner_account, row.name), { ...row }); }
  listDataSets(owner) {
    return [...this.data_sets.values()]
      .filter((d) => !owner || d.owner_account === owner)
      .sort((a, b) => (a.owner_account + a.name).localeCompare(b.owner_account + b.name));
  }

  // saves
  putSave(row) { this.saves.set(MemoryDB.setKey(row.owner_account, row.slot), { ...row }); }
  getSave(owner, slot) { return this.saves.get(MemoryDB.setKey(owner, slot)) || null; }
  deleteSave(owner, slot) { this.saves.delete(MemoryDB.setKey(owner, slot)); }
  listSaves(owner) { return [...this.saves.values()].filter((s) => s.owner_account === owner); }

  // persistence
  toJSON() {
    const blob = (r) => ({ ...r, content: toBase64(r.content) });
    return {
      data_files: [...this.data_files.values()].map(blob),
      data_versions: [...this.data_versions.values()],
      data_sets: [...this.data_sets.values()],
      saves: [...this.saves.values()].map(blob),
    };
  }

  load() {
    const text = this.persist.load();
    if (!text) return;
    const j = JSON.parse(text);
    const unblob = (r) => ({ ...r, content: fromBase64(r.content) });
    for (const r of j.data_files) this.insertFile(unblob(r));
    for (const r of j.data_versions) this.insertVersion(r);
    for (const r of j.data_sets) this.upsertDataSet(r);
    for (const r of j.saves || []) this.putSave(unblob(r));
  }

  flush() { if (this.persist) this.persist.save(JSON.stringify(this.toJSON())); }

  isEmpty() { return this.data_versions.size === 0; }
}
