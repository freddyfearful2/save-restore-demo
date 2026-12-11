import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultFiles, newGame, seededServer, FAKE_REF } from './helpers.js';
import { run, step } from '../src/engine/sim.js';
import { saveGame, restoreGame, stateHash, validateSave, RestoreError } from '../src/engine/save.js';
import { determinismCheck, runWithInputs, scriptedInputs } from '../src/engine/determinism.js';
import { createGame } from '../src/engine/sim.js';

const roundTrip = (save) => JSON.parse(JSON.stringify(save));

/** A game that has been played for a while: chopped trees, placed fires, projectiles, timers in the queue. */
function playedGame(seed = 7, ticks = 800) {
  const g = newGame(seed);
  runWithInputs(g, ticks, scriptedInputs(99));
  return g;
}

test('a played game has the interesting state the save must capture', () => {
  const g = playedGame();
  const s = g.state;
  assert.ok(s.queue.length > 0, 'scheduled events pending');
  assert.ok(s.entities.some((e) => e.kind === 'npc'), 'npcs');
  assert.ok(s.grid.tiles.some((t) => t.grow > 0), 'tiles with grow timers');
  assert.ok(s.tick === 800 && s.clock.day === 1 && s.clock.timeOfDay === 200);
});

test('round trip: save -> JSON -> restore gives an identical state (deep equal and same hash)', () => {
  const g = playedGame();
  const save = roundTrip(saveGame(g));
  const r = restoreGame(save, { rules: g.rules, dataRef: g.dataRef });
  assert.deepEqual(r.state, g.state);
  assert.equal(stateHash(r.state), stateHash(g.state));
  assert.deepEqual(saveGame(r, { savedAt: 'x' }), saveGame(g, { savedAt: 'x' }));
});

test('determinism: save at T, run N, restore, run N again -> identical hash', () => {
  for (const seed of [1, 2, 3]) {
    const g = playedGame(seed, 300);
    const res = determinismCheck(g, 1000);
    assert.equal(res.hashRestored, res.hashAtSave);
    assert.equal(res.hashRun1, res.hashRun2);
    assert.ok(res.pass);
    assert.notEqual(res.hashRun1, res.hashAtSave, 'the state actually changed');
  }
});

test('determinism holds with no inputs too, and pending timers fire on the same tick after restore', () => {
  const g = playedGame();
  const save = roundTrip(saveGame(g));
  const firstEvent = g.state.queue[0];
  assert.ok(firstEvent, 'there is a pending event');
  const fired = (game) => {
    // run until the event with that id leaves the queue; return the tick it fired on
    while (game.state.queue.some((q) => q.id === firstEvent.id)) step(game);
    return game.state.tick;
  };
  const t1 = fired(g);
  run(g, 200);
  const r = restoreGame(save, { rules: g.rules, dataRef: g.dataRef });
  const t2 = fired(r);
  run(r, 200);
  assert.equal(t1, firstEvent.tick);
  assert.equal(t2, firstEvent.tick);
  assert.equal(stateHash(r.state), stateHash(g.state));
});

test('different seeds give different worlds (the PRNG really drives the sim)', () => {
  assert.notEqual(stateHash(newGame(1).state), stateHash(newGame(2).state));
  assert.equal(stateHash(newGame(1).state), stateHash(newGame(1).state));
});

test('save validation rejects wrong types and out-of-range values', () => {
  const g = playedGame();
  const R = g.rules;
  const good = roundTrip(saveGame(g));
  assert.deepEqual(validateSave(good, R), { ok: true, errors: [] });

  const bad = (mutate, expect) => {
    const s = roundTrip(good);
    mutate(s);
    const v = validateSave(s, R);
    assert.equal(v.ok, false, `expected failure for ${expect}`);
    assert.ok(v.errors.some((e) => e.includes(expect)), `${expect} not in:\n${v.errors.join('\n')}`);
  };
  const player = (s) => s.state.entities.find((e) => e.kind === 'player');

  bad((s) => { s.state.tick = 'abc'; }, '/save/state/tick: must be integer');
  bad((s) => { player(s).health = 999; }, 'must be <= 10');
  bad((s) => { player(s).health = -5; }, 'must be >= 1');
  bad((s) => { player(s).x = 1000; }, `/x: must be <= ${R.world.width - 1}`);
  bad((s) => { s.state.grid.tiles[0][0] = 99; }, '/save/state/grid/tiles/0/0: must be equal to one of the allowed values');
  bad((s) => { s.state.grid.tiles.pop(); }, 'must NOT have fewer than');
  bad((s) => { s.state.rng.s = -1; }, '/save/state/rng/s: must be >= 0');
  bad((s) => { s.state.cheat = true; }, "must NOT have additional properties 'cheat'");
  bad((s) => { player(s).inventory.push({ item: 77, count: 1 }); }, 'inventory');
  bad((s) => { s.state.clock.day = 50; }, '/save/state/clock: does not match tick');
  bad((s) => { s.state.entities.push({ ...player(s) }); }, 'duplicate id');
  bad((s) => { s.state.nextIds.event = 1; }, 'is not below nextIds.event');
  bad((s) => { s.state.queue[0].tick = 0; }, 'is already at tick');
  bad((s) => { const i = s.state.grid.tiles.findIndex((t) => t[4] > 0); s.state.grid.tiles[i][4] = 0; }, 'regrows but has no grow timer');
});

test('restore refuses an invalid save with the validation errors', () => {
  const g = playedGame();
  const s = roundTrip(saveGame(g));
  s.state.entities[0].health = 'full';
  assert.throws(() => restoreGame(s, { rules: g.rules, dataRef: g.dataRef }),
    (e) => e instanceof RestoreError && e.code === 'INVALID_SAVE' && /health: must be integer/.test(e.message));
});

test('restore is refused when the data version differs', async () => {
  const server = await seededServer();
  const andrew = server.db.getDataSet('andrew', 'default');
  const bob = server.db.getDataSet('bob', 'rocky');
  const a = await server.loadForGame(andrew.head_version);
  const b = await server.loadForGame(bob.head_version);
  const g = createGame({ ...a, seed: 3 });
  run(g, 50);
  const save = roundTrip(saveGame(g));
  assert.equal(save.dataSet.versionId, andrew.head_version);
  assert.equal(save.dataSet.contentHash, a.dataRef.contentHash);
  assert.throws(() => restoreGame(save, b),
    (e) => e.code === 'DATA_VERSION_MISMATCH' && /Restore refused/.test(e.message) && e.message.includes('andrew/default') && e.message.includes('bob/rocky'));
  // against the right version it works
  assert.equal(stateHash(restoreGame(save, a).state), stateHash(g.state));
});

test('server stores saves only after validation, gzip-compressed, and returns them intact', async () => {
  const server = await seededServer();
  const v = server.db.getDataSet('andrew', 'default').head_version;
  const g = createGame({ ...(await server.loadForGame(v)), seed: 9 });
  run(g, 100);
  const save = saveGame(g);
  const res = await server.putSave({ account: 'andrew', slot: 'slot1', save });
  assert.ok(res.ok);
  assert.ok(res.row.stored_size < res.row.raw_size / 4, 'compressed well');
  assert.deepEqual(await server.getSave('andrew', 'slot1'), roundTrip(save));
  const tampered = roundTrip(save);
  tampered.state.tick = -1;
  const bad = await server.putSave({ account: 'andrew', slot: 'slot2', save: tampered });
  assert.equal(bad.ok, false);
  assert.equal(server.db.getSave('andrew', 'slot2'), null);
});

test('engine has no hard-coded content: renamed tiles/items with new ids still run', () => {
  const f = defaultFiles();
  const rename = (obj, from, to) => { obj[to] = obj[from]; delete obj[from]; };
  // shuffle every id and rename a tile; the engine must only use the data
  f.tileData.tree.id = 40;
  rename(f.tileData, 'tree', 'pine');
  f.tileData.stump.regrow.to = 'pine';
  f.gameData.world.scatter[0].tile = 'pine';
  f.itemData.wood.id = 9;
  const g = newGame(4, f, FAKE_REF);
  runWithInputs(g, 500, scriptedInputs(1));
  assert.ok(g.state.grid.tiles.some((t) => t.t === 40));
  const res = determinismCheck(g, 300);
  assert.ok(res.pass);
});
