// Values the SERVER controls. They are deliberately not part of any data set, so an untrusted data
// set can never change them (e.g. it can't make the server tick 1000x per second).

/** Simulation ticks per second. Server-controlled: data sets may not set it. */
export const TPS = 10;

/** Keys a data set is not allowed to set; checked by the "limits" pass with a friendly message. */
export const SERVER_CONTROLLED_KEYS = ['tps', 'tickRate', 'maxPlayers', 'maxEntities'];

/** The files that make up one data set. */
export const DATA_FILES = ['gameData', 'tileData', 'itemData', 'recipes', 'playerData'];

export const SAVE_FORMAT = 'srd-save';
export const SAVE_VERSION = 1;

/** Hard limits so untrusted data (or saves) can't overload the server. */
export const LIMITS = {
  maxWidth: 64,
  maxHeight: 64,
  maxTiles: 64 * 48, // width * height
  maxDayLength: 100000,
  maxTileTypes: 32,
  maxItemTypes: 64,
  maxRecipes: 64,
  maxHealth: 1000,
  maxStack: 999,
  maxNpcs: 20,
  maxRespawnTicks: 100000,
  maxRegrowTicks: 100000,
  maxFuel: 100000,
  maxLight: 8,
  maxThrowRange: 32,
  maxDamage: 100,
  maxInventorySlots: 32,
  maxDrops: 8,
  maxRecipeInputs: 8,
  maxCount: 999,
  maxMoveCooldown: 100,
  maxStringLength: 64,
  maxFileBytes: 64 * 1024,
  // saves
  maxEntities: 1000,
  maxQueue: 5000,
  maxTick: 1e9,
};
