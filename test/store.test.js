import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultFiles, seededServer } from './helpers.js';
import { gzip, gunzip, toBase64, fromBase64 } from '../src/store/compress.js';
import { MemoryDB } from '../src/store/db.js';
import { createServer } from '../src/store/server.js';
import { createGame, run } from '../src/engine/sim.js';
import { stateHash } from '../src/engine/save.js';
import { canonicalJSON, deepClone } from '../src/util/canonical.js';
import { sha256 } from '../src/util/sha256.js';

test('compression round-trip (gzip) and it actually shrinks data', async () => {
  const text = canonicalJSON(defaultFiles(), true);
  const gz = await gzip(text);
  assert.equal(await gunzip(gz), text);
  assert.ok(gz.length < text.length / 2, `${gz.length} vs ${text.length}`);
  assert.deepEqual(fromBase64(toBase64(gz)), gz);
  assert.equal(await gunzip(await gzip('')), '');
  const unicode = 'héllo ✓ 世界'.repeat(100);
  assert.equal(await gunzip(await gzip(unicode)), unicode);
});

test('sha256 matches known vectors', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('content addressing: whitespace/key order do not matter, content does', async () => {
  const server = createServer(new MemoryDB());
  const f = defaultFiles();
  const r = await server.commit({ account: 'andrew', name: 'x', message: 'one', files: f });
  const reverseKeys = (v) => (Array.isArray(v) ? v.map(reverseKeys)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).reverse().map((k) => [k, reverseKeys(v[k])])) : v);
  const reordered = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, JSON.stringify(reverseKeys(v), null, 7)]));
  const ds = server.db.getDataSet('andrew', 'x');
  await assert.rejects(server.commit({ account: 'andrew', name: 'x', parent: ds.head_version, message: 'same', files: reordered }), /nothing changed/);
  assert.equal(server.db.data_files.size, 5);
  assert.ok(r.ok);
});

test('dedupe: a new version stores only the files that changed', async () => {
  const server = createServer(new MemoryDB());
  const f = defaultFiles();
  const v1 = await server.commit({ account: 'andrew', name: 'default', message: 'init', files: f });
  assert.deepEqual([v1.stats.newBlobs, v1.stats.reusedBlobs], [5, 0]);
  const f2 = deepClone(f);
  f2.tileData.tree.health = 4;
  const v2 = await server.commit({ account: 'andrew', name: 'default', parent: v1.version.id, message: 'tougher trees', files: f2 });
  assert.deepEqual([v2.stats.newBlobs, v2.stats.reusedBlobs], [1, 4]);
  for (const n of ['gameData', 'itemData', 'recipes', 'playerData']) assert.equal(v2.version.files[n], v1.version.files[n]);
  assert.notEqual(v2.version.files.tileData, v1.version.files.tileData);
  const s = server.stats();
  assert.equal(s.blobs, 6);
  assert.equal(s.fileRefs, 10);
  assert.ok(s.storedBytes < s.rawBytes && s.rawBytes < s.naiveBytes);
  assert.equal(s.savedBytes, s.naiveBytes - s.storedBytes);
  // stored content is gzip and decodes back to the canonical file
  const row = server.db.getFile(v2.version.files.tileData);
  assert.equal(await gunzip(row.content), canonicalJSON(f2.tileData, true));
});

test('invalid data sets are never stored', async () => {
  const server = createServer(new MemoryDB());
  const f = defaultFiles();
  f.tileData.tree.health = 'three';
  const r = await server.commit({ account: 'andrew', name: 'default', message: 'bad', files: f });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.message === '/tileData/tree/health: must be integer'));
  assert.equal(server.db.data_files.size, 0);
  assert.equal(server.db.data_versions.size, 0);
});

test('versions: history, parent links, immutability, stale parent rejected', async () => {
  const server = await seededServer();
  const hist = server.history('alice', 'big-forest');
  assert.deepEqual(hist.map((v) => v.owner_account), ['alice', 'andrew', 'andrew']);
  assert.equal(hist[0].parent_version, hist[1].id);
  assert.equal(hist[2].parent_version, null);
  assert.ok(Object.isFrozen(hist[0]) && Object.isFrozen(hist[0].files));
  // version id is the hash of its contents
  const { id, ...rest } = hist[0];
  assert.equal(id, sha256(canonicalJSON(rest)));
  await assert.rejects(server.commit({ account: 'alice', name: 'big-forest', parent: hist[1].id, message: 'x', files: defaultFiles() }), /has moved on/);
});

test('diff between two versions is per file and per key', async () => {
  const server = await seededServer();
  const [head, , root] = server.history('alice', 'big-forest');
  const d = await server.diff(root.id, head.id);
  const byFile = Object.fromEntries(d.files.map((f) => [f.file, f]));
  assert.equal(byFile.itemData.status, 'unchanged');
  assert.deepEqual(byFile.tileData.changes, [{ path: '/stump/regrow/ticks', kind: 'changed', from: 150, to: 100 }]);
  assert.ok(byFile.gameData.changes.some((c) => c.path === '/world/width' && c.from === 32 && c.to === 48));
});

test('revert creates a NEW version whose content equals the old snapshot', async () => {
  const server = await seededServer();
  const [head, v1] = server.history('andrew', 'default');
  const blobs = server.db.data_files.size;
  const r = await server.revert({ account: 'andrew', name: 'default', target: v1.id });
  assert.ok(r.ok);
  assert.notEqual(r.version.id, v1.id);
  assert.equal(r.version.parent_version, head.id);
  assert.equal(r.version.content_hash, v1.content_hash);
  assert.equal(r.stats.newBlobs, 0);
  assert.equal(server.db.data_files.size, blobs);
  assert.equal(server.history('andrew', 'default').length, 3);
});

test('fork copies nothing, and only the owner can commit', async () => {
  const server = await seededServer();
  const blobs = server.db.data_files.size;
  const versions = server.db.data_versions.size;
  const andrewHead = server.db.getDataSet('andrew', 'default').head_version;
  const ds = server.fork({ account: 'bob', fromOwner: 'andrew', fromName: 'default', name: 'mine' });
  assert.equal(ds.head_version, andrewHead);
  assert.equal(server.db.data_files.size, blobs);
  assert.equal(server.db.data_versions.size, versions);
  const f = await server.loadFiles(andrewHead);
  f.gameData.npcs.count = 0;
  const r = await server.commit({ account: 'bob', name: 'mine', parent: andrewHead, message: 'peaceful', files: f });
  assert.ok(r.ok && r.stats.newBlobs === 1);
  assert.equal(server.db.getDataSet('andrew', 'default').head_version, andrewHead, "andrew's data set is unaffected");
  // bob cannot write to andrew's data set: commits always go to account/name of the caller
  const ad = server.db.getDataSet('andrew', 'default');
  await assert.rejects(server.commit({ account: 'bob', name: 'default', parent: ad.head_version, message: 'hijack', files: f }), /has moved on/);
});

test('a running game is pinned: editing the data set never changes it', async () => {
  const server = await seededServer();
  const ds = server.db.getDataSet('andrew', 'default');
  const g = createGame({ ...(await server.loadForGame(ds.head_version)), seed: 1 });
  const twin = createGame({ ...(await server.loadForGame(ds.head_version)), seed: 1 });
  const f = await server.loadFiles(ds.head_version);
  f.tileData.tree.health = 50;
  f.playerData.player.damage = 99;
  await server.commit({ account: 'andrew', name: 'default', parent: ds.head_version, message: 'change', files: f });
  assert.equal(g.rules.tiles.tree.health, 3);
  assert.ok(Object.isFrozen(g.rules.tiles.tree));
  run(g, 300);
  run(twin, 300);
  assert.equal(stateHash(g.state), stateHash(twin.state));
  assert.equal(g.dataRef.versionId, ds.head_version);
});

test('persistence: the DB serialises to text and loads back identically', async () => {
  let stored = null;
  const persist = { load: () => stored, save: (t) => { stored = t; } };
  const s1 = createServer(new MemoryDB({ persist }));
  const r = await s1.commit({ account: 'andrew', name: 'default', message: 'init', files: defaultFiles() });
  const s2 = createServer(new MemoryDB({ persist }));
  assert.deepEqual(await s2.loadFiles(r.version.id), await s1.loadFiles(r.version.id));
  assert.deepEqual(s2.stats(), s1.stats());
});

test('corrupted blobs are detected by their hash', async () => {
  const server = createServer(new MemoryDB());
  const r = await server.commit({ account: 'andrew', name: 'default', message: 'init', files: defaultFiles() });
  const h = r.version.files.recipes;
  const row = server.db.getFile(h);
  server.db.data_files.set(h, { ...row, content: await gzip('{"evil": true}') });
  await assert.rejects(server.loadFiles(r.version.id), /failed its hash check/);
});
