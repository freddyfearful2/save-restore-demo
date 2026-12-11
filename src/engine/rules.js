// Turns a (validated) data set into lookup tables the engine uses. The engine itself has no content:
// every tile, item, recipe and stat comes from here. Rules are deep-frozen, so editing a data set
// later can never change a game that is already running on these rules.
import { deepClone } from '../util/canonical.js';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

export function compileRules(files) {
  const f = deepClone(files);
  const tiles = {};
  const tilesById = [];
  for (const [key, t] of Object.entries(f.tileData)) {
    tiles[key] = { ...t, key };
    tilesById[t.id] = tiles[key];
  }
  const items = {};
  const itemsById = [];
  for (const [key, it] of Object.entries(f.itemData)) {
    items[key] = { ...it, key };
    itemsById[it.id] = items[key];
  }
  const recipes = Object.keys(f.recipes).sort().map((key) => ({ key, ...f.recipes[key] }));
  return deepFreeze({
    title: f.gameData.title || '',
    world: f.gameData.world,
    npcs: f.gameData.npcs,
    tiles,
    tilesById,
    items,
    itemsById,
    recipes,
    player: f.playerData.player,
    npc: f.playerData.npc,
    // convenience ranges used by save validation
    tileIds: Object.values(tiles).map((t) => t.id).sort((a, b) => a - b),
    itemIds: Object.values(items).map((i) => i.id).sort((a, b) => a - b),
    maxTileHealth: Math.max(0, ...Object.values(tiles).map((t) => t.health || 0)),
    maxTileFuel: Math.max(0, ...Object.values(tiles).map((t) => (t.fuel ? t.fuel.max : 0))),
  });
}
