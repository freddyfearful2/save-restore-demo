import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultFiles } from './helpers.js';
import { validateDataSet, parseFiles } from '../src/data/validate.js';
import { deepClone } from '../src/util/canonical.js';

const errorsOf = (mutate) => {
  const f = defaultFiles();
  mutate(f);
  const v = validateDataSet(f);
  assert.equal(v.ok, false, 'expected the data set to be rejected');
  return v.errors;
};
const has = (errors, check, text) =>
  assert.ok(errors.some((e) => e.check === check && e.message.includes(text)),
    `missing [${check}] "${text}" in:\n${errors.map((e) => `[${e.check}] ${e.message}`).join('\n')}`);

test('the default data set is valid', () => {
  assert.deepEqual(validateDataSet(defaultFiles()), { ok: true, errors: [] });
});

test('schema: wrong types give readable path errors', () => {
  has(errorsOf((f) => { f.tileData.tree.health = 'lots'; }), 'schema', '/tileData/tree/health: must be integer');
  has(errorsOf((f) => { f.gameData.world.scatter[0].chance = 'high'; }), 'schema', '/gameData/world/scatter/0/chance: must be number');
  has(errorsOf((f) => { f.tileData.grass.walkable = 'yes'; }), 'schema', '/tileData/grass/walkable: must be boolean');
  has(errorsOf((f) => { f.itemData.wood.color = 'brown'; }), 'schema', '/itemData/wood/color: must match pattern');
});

test('schema: misspelled keys fail (additionalProperties: false) and missing keys are reported', () => {
  const errs = errorsOf((f) => { f.tileData.tree.helth = 3; delete f.playerData.player.damage; });
  has(errs, 'schema', "/tileData/tree: must NOT have additional properties 'helth'");
  has(errs, 'schema', "/playerData/player: must have required property 'damage'");
});

test('schema: allErrors reports every problem at once', () => {
  const errs = errorsOf((f) => { f.tileData.tree.health = 'x'; f.itemData.wood.stack = -1; f.recipes.campfire_kit.output.count = 0; });
  assert.ok(errs.filter((e) => e.check === 'schema').length >= 3);
});

test('schema: missing or unknown files', () => {
  const f = defaultFiles();
  delete f.recipes;
  f.extra = {};
  const v = validateDataSet(f);
  has(v.errors, 'schema', '/recipes: required file is missing');
  has(v.errors, 'schema', '/extra: unknown file');
});

test('references: things a schema cannot check across files', () => {
  has(errorsOf((f) => { f.recipes.campfire_kit.inputs[0].item = 'woood'; }), 'reference', "/recipes/campfire_kit/inputs/0/item: unknown item 'woood'");
  has(errorsOf((f) => { f.tileData.tree.drops[0].item = 'gold'; }), 'reference', "/tileData/tree/drops/0/item: unknown item 'gold'");
  has(errorsOf((f) => { f.tileData.stump.regrow.to = 'oak'; }), 'reference', "/tileData/stump/regrow/to: unknown tile 'oak'");
  has(errorsOf((f) => { f.itemData.campfire_kit.places = 'bonfire'; }), 'reference', "unknown tile 'bonfire'");
  has(errorsOf((f) => { f.gameData.world.baseTile = 'lava'; }), 'reference', "/gameData/world/baseTile: unknown tile 'lava'");
  has(errorsOf((f) => { f.gameData.world.baseTile = 'water'; }), 'reference', 'must be walkable');
  has(errorsOf((f) => { f.tileData.rock.id = 2; }), 'reference', "id 2 already used by 'tree'");
  has(errorsOf((f) => { f.playerData.npc.throwItem = 'wood'; }), 'reference', "item 'wood' is not throwable");
});

test('limits: maximum/maxItems and server-controlled values', () => {
  has(errorsOf((f) => { f.gameData.world.width = 100000; }), 'schema', '/gameData/world/width: must be <= 64');
  has(errorsOf((f) => { f.gameData.npcs.count = 5000; }), 'schema', '/gameData/npcs/count: must be <= 20');
  has(errorsOf((f) => { f.tileData.tree.health = 1e9; }), 'schema', '/tileData/tree/health: must be <= 1000');
  has(errorsOf((f) => { f.itemData.stone.throwable.range = 500; }), 'schema', 'must be <= 32');
  has(errorsOf((f) => { for (let i = 0; i < 40; i++) f.itemData[`junk${i}`] = { id: 100 + i, name: 'j', color: '#000000', stack: 1 }; f.recipes = deepClone(f.recipes); for (let i = 0; i < 70; i++) f.recipes[`r${i}`] = f.recipes.campfire_kit; }), 'schema', '/recipes: must NOT have more than 64 properties');
  has(errorsOf((f) => { f.gameData.world.width = 64; f.gameData.world.height = 64; }), 'limit', 'limit is 3072');
  has(errorsOf((f) => { f.gameData.world.tps = 1000; }), 'limit', "/gameData/world/tps: 'tps' is server-controlled");
  has(errorsOf((f) => { f.gameData.world.scatter[0].chance = 0.99; }), 'limit', 'chances add up to');
  has(errorsOf((f) => { f.playerData.player.startInventory[0].count = 500; }), 'limit', 'above the stack size');
  has(errorsOf((f) => { f.tileData.campfire.fuel.start = 999; }), 'limit', 'is above max');
  has(errorsOf((f) => { f.tileData.grass.name = 'x'.repeat(100000); }), 'limit', 'limit is 65536');
});

test('parse errors from text input are reported per file', () => {
  const { errors } = parseFiles({ tileData: '{ "tree": ', itemData: '{}' });
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /^\/tileData: invalid JSON/);
});
