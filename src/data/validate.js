// Server-side validation of a data set before it is stored. Three checks:
//   1. schema     - each file against its JSON Schema (ajv, draft-07, allErrors)
//   2. reference  - cross-file references (a schema can't see other files)
//   3. limit      - global limits and server-controlled values
// Errors are readable strings like "/tileData/tree/health: must be number".
import Ajv from '../../vendor/ajv.js';
import { SCHEMAS } from './schemas.js';
import { DATA_FILES, LIMITS, SERVER_CONTROLLED_KEYS } from '../engine/config.js';
import { canonicalJSON } from '../util/canonical.js';

let validators = null;
function getValidators() {
  if (!validators) {
    const ajv = new Ajv({ allErrors: true, strict: true });
    validators = {};
    for (const name of DATA_FILES) validators[name] = ajv.compile(SCHEMAS[name]);
  }
  return validators;
}

/** Turns one ajv error into "/file/path: message". */
export function formatAjvError(file, e) {
  let msg = e.message;
  if (e.keyword === 'additionalProperties') msg += ` '${e.params.additionalProperty}'`;
  if (e.keyword === 'enum') msg += ` (${e.params.allowedValues.join(', ')})`;
  if (e.keyword === 'propertyNames') msg = `invalid key '${e.params.propertyName}'`;
  return `/${file}${e.instancePath}: ${msg}`;
}

/**
 * Parses text files (if given as strings). Returns { files, errors }.
 * @param {Record<string, string|object>} input
 */
export function parseFiles(input) {
  const files = {};
  const errors = [];
  for (const [name, v] of Object.entries(input)) {
    if (typeof v !== 'string') { files[name] = v; continue; }
    try {
      files[name] = JSON.parse(v);
    } catch (err) {
      errors.push({ check: 'parse', file: name, message: `/${name}: invalid JSON (${err.message})` });
    }
  }
  return { files, errors };
}

/**
 * Validates a complete data set (object of parsed files).
 * @returns {{ ok: boolean, errors: {check:string, file:string, message:string}[] }}
 */
export function validateDataSet(files) {
  const errors = [];
  const err = (check, file, path, message) =>
    errors.push({ check, file, message: `/${file}${path}: ${message}` });

  // which files
  for (const name of DATA_FILES) {
    if (!(name in files)) err('schema', name, '', 'required file is missing');
  }
  for (const name of Object.keys(files)) {
    if (!DATA_FILES.includes(name)) err('schema', name, '', `unknown file (allowed: ${DATA_FILES.join(', ')})`);
  }

  // 1. schema
  const v = getValidators();
  let schemaOk = true;
  for (const name of DATA_FILES) {
    if (!(name in files)) { schemaOk = false; continue; }
    if (!v[name](files[name])) {
      schemaOk = false;
      for (const e of v[name].errors) errors.push({ check: 'schema', file: name, message: formatAjvError(name, e) });
    }
  }

  // 3a. limits that don't depend on structure (run even if schema failed)
  for (const name of Object.keys(files)) {
    const bytes = new TextEncoder().encode(canonicalJSON(files[name], true)).length;
    if (bytes > LIMITS.maxFileBytes) err('limit', name, '', `file is ${bytes} bytes, limit is ${LIMITS.maxFileBytes}`);
  }
  const gd = files.gameData;
  for (const obj of [gd, gd && gd.world]) {
    if (!obj || typeof obj !== 'object') continue;
    for (const k of SERVER_CONTROLLED_KEYS) {
      if (k in obj) {
        err('limit', 'gameData', obj === gd ? `/${k}` : `/world/${k}`,
          `'${k}' is server-controlled and cannot be set by a data set`);
      }
    }
  }

  // Reference + structural limits only make sense once every file has the right shape.
  if (!schemaOk) return { ok: false, errors };

  const { tileData: tiles, itemData: items, recipes, playerData } = files;
  const world = gd.world;
  const tileKey = (file, path, k) => { if (!(k in tiles)) err('reference', file, path, `unknown tile '${k}'`); };
  const itemKey = (file, path, k) => { if (!(k in items)) err('reference', file, path, `unknown item '${k}'`); };

  // 2. cross-file references
  tileKey('gameData', '/world/baseTile', world.baseTile);
  if (world.borderTile !== undefined) tileKey('gameData', '/world/borderTile', world.borderTile);
  world.scatter.forEach((s, i) => tileKey('gameData', `/world/scatter/${i}/tile`, s.tile));
  if (tiles[world.baseTile] && !tiles[world.baseTile].walkable) {
    err('reference', 'gameData', '/world/baseTile', `base tile '${world.baseTile}' must be walkable`);
  }

  const seenTileIds = new Map();
  for (const [k, t] of Object.entries(tiles)) {
    if (seenTileIds.has(t.id)) err('reference', 'tileData', `/${k}/id`, `id ${t.id} already used by '${seenTileIds.get(t.id)}'`);
    seenTileIds.set(t.id, k);
    (t.drops || []).forEach((d, i) => itemKey('tileData', `/${k}/drops/${i}/item`, d.item));
    if (t.becomes !== undefined) tileKey('tileData', `/${k}/becomes`, t.becomes);
    if (t.regrow) tileKey('tileData', `/${k}/regrow/to`, t.regrow.to);
    if (t.fuel) tileKey('tileData', `/${k}/fuel/burnoutTo`, t.fuel.burnoutTo);
    if (t.health !== undefined && t.becomes === undefined) {
      err('reference', 'tileData', `/${k}`, "a tile with 'health' needs 'becomes' (what it turns into when broken)");
    }
  }

  const seenItemIds = new Map();
  for (const [k, it] of Object.entries(items)) {
    if (seenItemIds.has(it.id)) err('reference', 'itemData', `/${k}/id`, `id ${it.id} already used by '${seenItemIds.get(it.id)}'`);
    seenItemIds.set(it.id, k);
    if (it.places !== undefined) tileKey('itemData', `/${k}/places`, it.places);
  }

  for (const [k, r] of Object.entries(recipes)) {
    r.inputs.forEach((s, i) => itemKey('recipes', `/${k}/inputs/${i}/item`, s.item));
    itemKey('recipes', `/${k}/output/item`, r.output.item);
  }

  const p = playerData.player;
  const n = playerData.npc;
  p.startInventory.forEach((s, i) => itemKey('playerData', `/player/startInventory/${i}/item`, s.item));
  n.drops.forEach((s, i) => itemKey('playerData', `/npc/drops/${i}/item`, s.item));
  itemKey('playerData', '/npc/throwItem', n.throwItem);
  if (items[n.throwItem] && !items[n.throwItem].throwable) {
    err('reference', 'playerData', '/npc/throwItem', `item '${n.throwItem}' is not throwable`);
  }

  // 3b. structural limits
  if (world.width * world.height > LIMITS.maxTiles) {
    err('limit', 'gameData', '/world', `map is ${world.width}x${world.height} = ${world.width * world.height} tiles, limit is ${LIMITS.maxTiles}`);
  }
  const totalChance = world.scatter.reduce((a, s) => a + s.chance, 0);
  if (totalChance > 1) err('limit', 'gameData', '/world/scatter', `chances add up to ${totalChance}, must be <= 1`);
  for (const [k, t] of Object.entries(tiles)) {
    if (t.fuel && t.fuel.start > t.fuel.max) err('limit', 'tileData', `/${k}/fuel/start`, `start (${t.fuel.start}) is above max (${t.fuel.max})`);
  }
  if (p.startInventory.length > p.inventorySlots) {
    err('limit', 'playerData', '/player/startInventory', `${p.startInventory.length} stacks but only ${p.inventorySlots} inventory slots`);
  }
  p.startInventory.forEach((s, i) => {
    const it = items[s.item];
    if (it && s.count > it.stack) err('limit', 'playerData', `/player/startInventory/${i}/count`, `${s.count} is above the stack size of '${s.item}' (${it.stack})`);
  });

  return { ok: errors.length === 0, errors };
}
