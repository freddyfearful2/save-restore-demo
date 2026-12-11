// Browser UI. All game logic lives in src/engine, all storage in src/store: this file only wires DOM to them.
import { DATA_FILES, TPS } from '../engine/config.js';
import { createGame, step } from '../engine/sim.js';
import { saveGame, restoreGame, stateHash } from '../engine/save.js';
import { determinismCheck } from '../engine/determinism.js';
import { parseFiles, validateDataSet } from '../data/validate.js';
import { MemoryDB } from '../store/db.js';
import { createServer } from '../store/server.js';
import { seedDemo, ACCOUNTS } from '../seed.js';
import { canonicalJSON, shortHash } from '../util/canonical.js';
import { render } from './render.js';

const LS_DB = 'srd-db-v1';
const LS_ACCOUNT = 'srd-account';
const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : String(c));
  return n;
}
const fmtBytes = (b) => (b < 1024 ? `${b} B` : `${(b / 1024).toFixed(1)} KB`);
const fmtDate = (iso) => (iso || '').replace('T', ' ').slice(0, 16);
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable: demo still works in memory */ } };
const lsDel = (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } };

function showMsg(node, kind, ...content) {
  node.hidden = false;
  node.className = `msg ${kind}`;
  node.replaceChildren(...content);
}

// ---------------- state ----------------
let server;
let account = 'andrew';
let game = null;
let gameSeed = 0;
let paused = false;
let hashShown = { tick: -1, hash: '' };

let selected = null; // { owner, name }
let editBase = null; // version id the editor was loaded from
let baseTexts = {};
let drafts = {};
let activeFile = 'tileData';
let errorFiles = new Set();

// ---------------- boot ----------------
async function boot() {
  const defaults = {};
  for (const n of DATA_FILES) defaults[n] = await (await fetch(`data/default/${n}.json`)).json();

  const persist = { load: () => lsGet(LS_DB), save: (t) => lsSet(LS_DB, t) };
  let db;
  try {
    db = new MemoryDB({ persist });
  } catch (e) {
    console.warn('stored DB unreadable, starting fresh', e);
    lsDel(LS_DB);
    db = new MemoryDB({ persist });
  }
  server = createServer(db);
  if (db.isEmpty()) await seedDemo(server, defaults);

  const saved = lsGet(LS_ACCOUNT);
  if (ACCOUNTS.includes(saved)) account = saved;
  $('account').replaceChildren(...ACCOUNTS.map((a) => el('option', { value: a, selected: a === account }, a)));
  $('account').addEventListener('change', (e) => { account = e.target.value; lsSet(LS_ACCOUNT, account); refreshAccount(); });
  $('resetDb').addEventListener('click', () => {
    if (confirm('Wipe the demo database in this browser (data sets, versions, saves) and re-seed it?')) { lsDel(LS_DB); location.reload(); }
  });

  setupTabs();
  setupKeyboard();
  setupGamePanel();
  setupDataPanel();

  const andrew = server.db.getDataSet('andrew', 'default');
  await startGame(andrew.head_version, 12345);
  await selectSet('andrew', 'default');
  refreshAccount();
  requestAnimationFrame(loop);
}

function refreshAccount() {
  $('slotOwner').textContent = `(${account})`;
  renderSlots();
  renderSetList();
  if (selected) { $('forkName').value = `${selected.name}-${account}`; renderSetDetail(); }
}

// ---------------- tabs ----------------
function setupTabs() {
  const tabs = [...document.querySelectorAll('[role=tab]')];
  for (const t of tabs) {
    t.addEventListener('click', () => {
      for (const o of tabs) o.setAttribute('aria-selected', String(o === t));
      for (const b of document.querySelectorAll('.tabBody')) b.hidden = b.dataset.body !== t.dataset.tab;
      if (t.dataset.tab === 'storage') renderStorage();
    });
  }
}

// ---------------- game loop + input ----------------
const held = [];
const oneShot = { act: false, place: false, throw: false, craft: null };
const KEY_DIRS = { KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right' };

function setupKeyboard() {
  const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  window.addEventListener('keydown', (e) => {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    const dir = KEY_DIRS[e.code];
    if (dir) { if (!held.includes(dir)) held.push(dir); e.preventDefault(); return; }
    if (e.code === 'Space') { oneShot.act = true; e.preventDefault(); }
    else if (e.code === 'KeyP') oneShot.place = true;
    else if (e.code === 'KeyG') oneShot.throw = true;
    else if (/^Digit[1-9]$/.test(e.code) && game) {
      const r = game.rules.recipes[Number(e.code.slice(5)) - 1];
      if (r) oneShot.craft = r.key;
    }
  });
  window.addEventListener('keyup', (e) => {
    const dir = KEY_DIRS[e.code];
    if (dir) { const i = held.indexOf(dir); if (i >= 0) held.splice(i, 1); }
  });
  window.addEventListener('blur', () => { held.length = 0; });
  $('view').addEventListener('click', () => $('view').focus());
}

const me = () => game && game.state.entities.find((e) => e.kind === 'player');

function tick() {
  const p = me();
  if (p) {
    p.input.move = held.length ? held[held.length - 1] : null;
    if (oneShot.act) p.input.act = true;
    if (oneShot.place) p.input.place = true;
    if (oneShot.throw) p.input.throw = true;
    if (oneShot.craft) p.input.craft = oneShot.craft;
  }
  oneShot.act = oneShot.place = oneShot.throw = false;
  oneShot.craft = null;
  step(game);
}

let acc = 0;
let last = performance.now();
function loop(now) {
  acc += Math.min(250, now - last);
  last = now;
  const dt = 1000 / TPS;
  while (acc >= dt) {
    if (game && !paused) tick();
    acc -= dt;
  }
  if (game) { render($('view'), game); hud(); }
  requestAnimationFrame(loop);
}

function hud() {
  const s = game.state;
  const R = game.rules;
  $('hudTick').textContent = s.tick;
  $('hudDay').textContent = s.clock.day;
  const phase = s.clock.timeOfDay / R.world.dayLength;
  const hours = Math.floor(((phase * 24) + 6) % 24);
  $('hudTime').textContent = `${String(hours).padStart(2, '0')}:00`;
  const p = me();
  $('hudHealth').textContent = p ? `${p.health}/${R.player.maxHealth}` : '—';
  if (s.tick !== hashShown.tick && (paused || s.tick % 10 === 0 || hashShown.tick < 0)) {
    hashShown = { tick: s.tick, hash: stateHash(s) };
    $('hudHash').textContent = shortHash(hashShown.hash);
  }
  const invKey = p ? JSON.stringify(p.inventory) : '';
  if ($('inventory').dataset.k !== invKey) {
    $('inventory').dataset.k = invKey;
    $('inventory').replaceChildren(
      el('span', { class: 'muted' }, 'Inventory:'),
      ...(p && p.inventory.length ? p.inventory.map((st) => {
        const it = R.itemsById[st.item];
        return el('span', { class: 'chip' }, el('i', { style: `background:${it.color}` }), `${it.name} × ${st.count}`);
      }) : [el('span', { class: 'muted' }, 'empty')]),
    );
  }
}

function renderRecipes() {
  const R = game.rules;
  $('recipeList').replaceChildren(
    el('span', { class: 'muted' }, 'Recipes:'),
    ...(R.recipes.length ? R.recipes.map((r, i) => el('span', { class: 'chip' },
      el('kbd', {}, String(i + 1)),
      `${r.inputs.map((x) => `${x.count} ${R.items[x.item].name}`).join(' + ')} → ${r.output.count} ${R.items[r.output.item].name}`))
      : [el('span', { class: 'muted' }, 'none')]),
  );
}

function setGame(g, seed = gameSeed) {
  game = g;
  gameSeed = seed;
  hashShown = { tick: -1, hash: '' };
  const d = g.dataRef;
  $('running').replaceChildren(
    'Running ', el('b', {}, `${d.owner}/${d.name}`), ' @ ', el('code', {}, shortHash(d.versionId)),
    el('span', { class: 'muted' }, ` (pinned) · "${g.rules.title || 'untitled'}" · ${g.state.grid.w}×${g.state.grid.h}`),
  );
  renderRecipes();
  $('saveJson').textContent = '';
}

async function startGame(versionId, seed) {
  const { rules, dataRef } = await server.loadForGame(versionId);
  setGame(createGame({ rules, dataRef, seed }), seed);
}

// ---------------- game panel ----------------
function setupGamePanel() {
  $('pause').addEventListener('click', () => { paused = !paused; $('pause').textContent = paused ? 'Resume' : 'Pause'; });
  $('stepBtn').addEventListener('click', () => { if (game) tick(); });

  $('ngSet').addEventListener('change', fillVersionSelect);
  $('ngStart').addEventListener('click', async () => {
    const seed = Math.max(0, Math.min(4294967295, Math.floor(Number($('ngSeed').value) || 0)));
    await startGame($('ngVersion').value, seed);
    $('view').focus();
  });

  $('saveBtn').addEventListener('click', async () => {
    const slot = $('slotName').value.trim();
    try {
      const res = await server.putSave({ account, slot, save: saveGame(game) });
      if (!res.ok) { showMsg($('saveMsg'), 'bad', 'Save rejected by server validation:\n' + res.errors.join('\n')); return; }
      showMsg($('saveMsg'), 'ok', `Saved "${slot}" at tick ${res.row.tick} · state hash ${shortHash(res.row.state_hash)} · ${fmtBytes(res.row.raw_size)} → ${fmtBytes(res.row.stored_size)} gzip`);
      renderSlots();
    } catch (e) { showMsg($('saveMsg'), 'bad', e.message); }
  });

  $('saveFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) { showMsg($('saveMsg'), 'bad', 'File is too large to be a save (limit 2 MB).'); return; }
    let save;
    try { save = JSON.parse(await f.text()); } catch (err) { showMsg($('saveMsg'), 'bad', `Not valid JSON: ${err.message}`); return; }
    tryRestore(save, `file ${f.name}`);
  });

  $('detBtn').addEventListener('click', () => {
    const n = Math.max(1, Math.min(20000, Math.floor(Number($('detN').value) || 1)));
    const t0 = performance.now();
    const r = determinismCheck(game, n);
    const ms = Math.round(performance.now() - t0);
    setGame(r.game);
    const line = (k, v) => el('div', { class: 'mono' }, `${k.padEnd(26)} ${v}`);
    showMsg($('detOut'), r.pass ? 'ok' : 'bad',
      el('div', { class: 'verdict' }, r.pass ? 'PASS' : 'FAIL'),
      line(`hash at save (tick ${r.tick})`, shortHash(r.hashAtSave)),
      line('hash right after restore', shortHash(r.hashRestored)),
      line(`run 1 after ${n} ticks`, r.hashRun1),
      line(`run 2 after ${n} ticks`, r.hashRun2),
      el('div', {}, `${2 * n} ticks simulated in ${ms} ms. The game continues from the restored copy (tick ${r.game.state.tick}).`),
    );
  });

  document.querySelector('details.raw').addEventListener('toggle', (e) => {
    if (e.target.open && game) $('saveJson').textContent = JSON.stringify(saveGame(game), null, 1);
  });
  fillSetSelect();
}

function fillSetSelect() {
  const keep = $('ngSet').value;
  const sets = server.listDataSets();
  $('ngSet').replaceChildren(...sets.map((d) => {
    const k = `${d.owner_account}/${d.name}`;
    return el('option', { value: k, selected: k === keep || (!keep && k === 'andrew/default') }, k);
  }));
  fillVersionSelect();
}

function fillVersionSelect() {
  const [owner, name] = $('ngSet').value.split('/');
  const hist = server.history(owner, name);
  $('ngVersion').replaceChildren(...hist.map((v, i) =>
    el('option', { value: v.id }, `${shortHash(v.id)}${i === 0 ? ' (head)' : ''} · ${v.message}`)));
}

function tryRestore(save, label) {
  try {
    const g = restoreGame(save, { rules: game.rules, dataRef: game.dataRef });
    setGame(g);
    showMsg($('saveMsg'), 'ok', `Restored ${label}: tick ${g.state.tick}, state hash ${shortHash(stateHash(g.state))}. Everything (map, timers, entities, inventories, PRNG, event queue) is exactly as it was saved.`);
  } catch (e) {
    if (e.code === 'DATA_VERSION_MISMATCH') {
      const vid = save.dataSet.versionId;
      const known = server.getVersion(vid);
      showMsg($('saveMsg'), 'bad', e.message, known
        ? el('div', { class: 'row' }, el('button', {
          class: 'primary',
          onclick: async () => {
            try {
              const t = await server.loadForGame(vid);
              setGame(restoreGame(save, t));
              showMsg($('saveMsg'), 'ok', `Started a game on ${t.dataRef.owner}/${t.dataRef.name} @ ${shortHash(vid)} and restored ${label} (tick ${game.state.tick}).`);
            } catch (err) { showMsg($('saveMsg'), 'bad', err.message); }
          },
        }, "Switch to the save's data version and restore"))
        : el('div', {}, 'That data version is not in this database.'));
    } else {
      showMsg($('saveMsg'), 'bad', e.message);
    }
  }
}

function renderSlots() {
  const rows = server.listSaves(account).sort((a, b) => a.slot.localeCompare(b.slot));
  const body = $('slotTable').querySelector('tbody');
  if (!rows.length) { body.replaceChildren(el('tr', {}, el('td', { colspan: 5, class: 'muted' }, 'No saves yet for this account.'))); return; }
  body.replaceChildren(...rows.map((r) => el('tr', {},
    el('td', {}, r.slot),
    el('td', { class: 'num' }, r.tick),
    el('td', { class: 'mono' }, `${r.data.owner}/${r.data.name}@${shortHash(r.data.versionId)}`),
    el('td', { class: 'num' }, `${fmtBytes(r.raw_size)} → ${fmtBytes(r.stored_size)}`),
    el('td', { class: 'acts' },
      el('button', { class: 'small', onclick: async () => tryRestore(await server.getSave(account, r.slot), `"${r.slot}"`) }, 'Restore'),
      ' ',
      el('button', {
        class: 'small ghost',
        onclick: async () => {
          const save = await server.getSave(account, r.slot);
          const url = URL.createObjectURL(new Blob([JSON.stringify(save, null, 1)], { type: 'application/json' }));
          const a = el('a', { href: url, download: `${r.slot}.save.json` });
          document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
      }, 'Download'),
      ' ',
      el('button', { class: 'small ghost', onclick: () => { server.deleteSave(account, r.slot); renderSlots(); } }, 'Delete'),
    ))));
}

// ---------------- data set panel ----------------
function setupDataPanel() {
  $('editor').addEventListener('input', () => {
    drafts[activeFile] = $('editor').value;
    renderFileTabs();
  });
  $('validateBtn').addEventListener('click', () => {
    const { files, errors } = parseFiles(drafts);
    const all = errors.length ? errors : validateDataSet(files).errors;
    showErrors(all, 'Valid: passes schema, reference and limit checks.');
  });
  $('commitBtn').addEventListener('click', commitDraft);
  $('discardBtn').addEventListener('click', () => loadEditor(editBase));
  $('diffBtn').addEventListener('click', runDiff);
  $('forkBtn').addEventListener('click', async () => {
    const name = $('forkName').value.trim();
    try {
      server.fork({ account, fromOwner: selected.owner, fromName: selected.name, versionId: editBase, name });
      fillSetSelect();
      await selectSet(account, name);
      showMsg($('valOut'), 'ok', `Forked into ${account}/${name}. No files were copied: the fork points at the same immutable version. Edit and save to diverge.`);
    } catch (e) { showMsg($('valOut'), 'bad', e.message); }
  });
}

function renderSetList() {
  const sets = server.listDataSets();
  sets.sort((a, b) => (b.owner_account === account) - (a.owner_account === account));
  $('setList').replaceChildren(...sets.map((d) => {
    const mine = d.owner_account === account;
    const on = selected && selected.owner === d.owner_account && selected.name === d.name;
    return el('li', {}, el('button', { 'aria-pressed': String(!!on), onclick: () => selectSet(d.owner_account, d.name) },
      el('span', {}, el('b', {}, `${d.owner_account}/${d.name}`), mine ? el('span', { class: 'tag', style: 'margin-left:6px' }, 'yours') : null,
        d.forked_from ? el('span', { class: 'muted' }, ` fork of ${d.forked_from.owner}/${d.forked_from.name}`) : null),
      el('code', { class: 'muted' }, shortHash(d.head_version))));
  }));
}

async function selectSet(owner, name) {
  selected = { owner, name };
  const ds = server.db.getDataSet(owner, name);
  $('forkName').value = `${name}-${account}`;
  $('diffOut').hidden = true;
  $('valOut').hidden = true;
  renderSetList();
  await loadEditor(ds.head_version);
}

async function loadEditor(versionId) {
  editBase = versionId;
  const files = await server.loadFiles(versionId);
  baseTexts = {};
  for (const n of DATA_FILES) baseTexts[n] = canonicalJSON(files[n], true);
  drafts = { ...baseTexts };
  errorFiles = new Set();
  renderSetDetail();
}

function canEdit() { return selected && selected.owner === account; }

function renderSetDetail() {
  const ds = server.db.getDataSet(selected.owner, selected.name);
  $('setDetail').hidden = false;
  $('setTitle').textContent = `${ds.owner_account}/${ds.name}`;
  const info = [`Head ${shortHash(ds.head_version)}.`];
  if (ds.forked_from) info.push(`Forked from ${ds.forked_from.owner}/${ds.forked_from.name} @ ${shortHash(ds.forked_from.version)}.`);
  info.push(canEdit() ? 'You own this data set.' : `Owned by ${ds.owner_account}: read-only for you. Fork it to make your own copy.`);
  $('setInfo').textContent = info.join(' ');
  $('forkRow').hidden = canEdit();

  const hist = server.history(ds.owner_account, ds.name);
  const body = $('histTable').querySelector('tbody');
  body.replaceChildren(...hist.map((v, i) => el('tr', { class: v.id === editBase ? 'current' : '' },
    el('td', {}, el('input', { type: 'radio', name: 'dA', value: v.id, checked: i === Math.min(1, hist.length - 1), 'aria-label': 'diff from' })),
    el('td', {}, el('input', { type: 'radio', name: 'dB', value: v.id, checked: i === 0, 'aria-label': 'diff to' })),
    el('td', { class: 'mono' }, shortHash(v.id), i === 0 ? el('span', { class: 'tag', style: 'margin-left:4px' }, 'head') : null),
    el('td', {}, v.owner_account),
    el('td', { class: 'mono' }, fmtDate(v.created_at)),
    el('td', {}, v.message),
    el('td', { class: 'acts' },
      el('button', { class: 'small', title: 'Load this version into the editor', onclick: () => loadEditor(v.id) }, 'View'),
      ' ',
      el('button', { class: 'small', title: 'Start a new game pinned to this version', onclick: async () => { await startGame(v.id, gameSeed || 12345); $('view').focus(); } }, 'Play'),
      i > 0 && canEdit() ? [' ', el('button', {
        class: 'small ghost',
        title: 'Create a new version whose files equal this one',
        onclick: async () => {
          try {
            const r = await server.revert({ account, name: ds.name, target: v.id });
            afterCommit(r, `Reverted: new version ${r.ok ? shortHash(r.version.id) : ''} restores the snapshot of ${shortHash(v.id)}.`);
          } catch (e) { showMsg($('valOut'), 'bad', e.message); }
        },
      }, 'Revert to')] : null,
    ))));

  const baseV = server.getVersion(editBase);
  $('editBase').textContent = `(loaded from ${shortHash(editBase)}${editBase === ds.head_version ? ', head' : ''}${baseV ? ` · "${baseV.message}"` : ''})`;
  $('editor').readOnly = !canEdit();
  $('commitBtn').disabled = !canEdit();
  $('commitMsg').disabled = !canEdit();
  renderFileTabs();
  $('editor').value = drafts[activeFile] ?? '';
}

function renderFileTabs() {
  $('fileTabs').replaceChildren(...DATA_FILES.map((n) => el('button', {
    'aria-pressed': String(n === activeFile),
    class: [drafts[n] !== baseTexts[n] ? 'dirty' : '', errorFiles.has(n) ? 'err' : ''].join(' '),
    onclick: () => { activeFile = n; renderFileTabs(); $('editor').value = drafts[n]; },
  }, `${n}.json`)));
}

function showErrors(errors, okText) {
  errorFiles = new Set(errors.map((e) => e.file));
  renderFileTabs();
  if (!errors.length) { showMsg($('valOut'), 'ok', okText); return; }
  showMsg($('valOut'), 'bad', `${errors.length} problem${errors.length > 1 ? 's' : ''} (click one to jump to it):`,
    el('ul', {}, ...errors.map((e) => el('li', { onclick: () => jumpTo(e) }, el('span', { class: 'tag' }, e.check), e.message))));
}

function jumpTo(e) {
  if (!DATA_FILES.includes(e.file)) return;
  activeFile = e.file;
  renderFileTabs();
  const ta = $('editor');
  ta.value = drafts[e.file];
  const path = e.message.split(':')[0].split('/').slice(2).filter((p) => p && !/^\d+$/.test(p));
  let pos = 0;
  let len = 0;
  for (const seg of path) {
    const i = ta.value.indexOf(`"${seg}"`, pos);
    if (i < 0) break;
    pos = i;
    len = seg.length + 2;
  }
  ta.focus();
  ta.setSelectionRange(pos, pos + len);
}

async function commitDraft() {
  const ds = server.db.getDataSet(selected.owner, selected.name);
  try {
    const r = await server.commit({
      account, name: ds.name, parent: ds.head_version,
      message: $('commitMsg').value.trim() || 'Edit data', files: drafts,
    });
    if (r.ok) {
      afterCommit(r, `Stored version ${shortHash(r.version.id)}. ${r.stats.newBlobs} new file blob${r.stats.newBlobs === 1 ? '' : 's'} (${fmtBytes(r.stats.rawBytes)} → ${fmtBytes(r.stats.storedBytes)} gzip), ${r.stats.reusedBlobs} unchanged file${r.stats.reusedBlobs === 1 ? '' : 's'} reused by hash. The running game is untouched (still pinned to ${shortHash(game.dataRef.versionId)}).`);
      $('commitMsg').value = '';
    } else {
      showErrors(r.errors, '');
      $('valOut').prepend('Rejected by the server, nothing was stored. ');
    }
  } catch (e) { showMsg($('valOut'), 'bad', e.message); }
}

function afterCommit(r, text) {
  if (!r.ok) { showErrors(r.errors, ''); return; }
  fillSetSelect();
  loadEditor(r.version.id).then(() => showMsg($('valOut'), 'ok', text));
  renderSetList();
}

async function runDiff() {
  const a = document.querySelector('input[name=dA]:checked');
  const b = document.querySelector('input[name=dB]:checked');
  if (!a || !b) return;
  const d = await server.diff(a.value, b.value);
  const out = $('diffOut');
  out.hidden = false;
  const show = (v) => JSON.stringify(v);
  out.replaceChildren(el('div', { class: 'note' }, `Diff ${shortHash(d.from)} → ${shortHash(d.to)}`),
    ...d.files.map((f) => el('div', { class: 'diffFile' },
      el('span', { class: 'name' }, `${f.file}.json `),
      f.status === 'unchanged' ? el('span', { class: 'same' }, 'unchanged (same hash)') : el('span', {}, `${f.changes.length} change${f.changes.length === 1 ? '' : 's'}`),
      f.changes.length ? el('ul', {}, ...f.changes.map((c) => el('li', {},
        `${c.path}  `,
        c.kind !== 'added' ? el('span', { class: 'del' }, show(c.from)) : el('span', { class: 'muted' }, '(none)'),
        ' → ',
        c.kind !== 'removed' ? el('span', { class: 'add' }, show(c.to)) : el('span', { class: 'muted' }, '(removed)')))) : null)));
}

// ---------------- storage panel ----------------
function renderStorage() {
  const s = server.stats();
  const card = (v, k) => el('div', { class: 'stat' }, el('div', { class: 'v' }, v), el('div', { class: 'k' }, k));
  const pct = s.naiveBytes ? Math.round((s.savedBytes / s.naiveBytes) * 100) : 0;
  $('stats').replaceChildren(
    card(s.versions, 'versions'),
    card(s.dataSets, 'data sets (named refs)'),
    card(`${s.fileRefs} → ${s.blobs}`, 'file references → distinct blobs stored'),
    card(fmtBytes(s.naiveBytes), 'naive: every version stores every file, raw'),
    card(fmtBytes(s.rawBytes), 'distinct files, raw'),
    card(fmtBytes(s.storedBytes), 'actually stored (dedupe + gzip)'),
    card(`${pct}%`, `saved (${fmtBytes(s.savedBytes)})`),
    card(`${s.saves}`, `game saves · ${fmtBytes(s.saveRaw)} → ${fmtBytes(s.saveStored)} gzip`),
  );
  const used = new Map();
  for (const v of server.db.data_versions.values()) {
    for (const [fname, h] of Object.entries(v.files)) {
      if (!used.has(h)) used.set(h, { n: 0, names: new Set() });
      used.get(h).n++;
      used.get(h).names.add(fname);
    }
  }
  $('filesTable').querySelector('tbody').replaceChildren(...[...server.db.data_files.values()].map((f) => el('tr', {},
    el('td', { class: 'mono' }, shortHash(f.hash), el('span', { class: 'muted' }, ` ${[...(used.get(f.hash)?.names || [])].join(', ')}`)),
    el('td', { class: 'num' }, fmtBytes(f.raw_size)),
    el('td', { class: 'num' }, fmtBytes(f.stored_size)),
    el('td', { class: 'num' }, `${Math.round((f.stored_size / f.raw_size) * 100)}%`),
    el('td', { class: 'num' }, `${used.get(f.hash)?.n || 0} version(s)`))));
  $('versionsTable').querySelector('tbody').replaceChildren(...[...server.db.data_versions.values()].map((v) => el('tr', {},
    el('td', { class: 'mono' }, shortHash(v.id)),
    el('td', {}, `${v.owner_account}/${v.data_set}`),
    el('td', { class: 'mono' }, shortHash(v.parent_version)),
    el('td', { class: 'mono' }, Object.entries(v.files).map(([k, h]) => `${k}:${h.slice(0, 6)}`).join(' ')))));
}

boot().catch((e) => {
  console.error(e);
  $('running').textContent = `Failed to start: ${e.message}`;
});
