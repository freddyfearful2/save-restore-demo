// JSON Schemas (draft-07) for each file of a data set.
// - additionalProperties: false everywhere, so a misspelled key ("helth") fails instead of being ignored.
// - maximum / maxItems / maxProperties / maxLength bound everything, so untrusted data can't overload the server.
import { LIMITS as L } from '../engine/config.js';

const key = { type: 'string', pattern: '^[a-z][a-z0-9_]*$', maxLength: 32 };
const name = { type: 'string', minLength: 1, maxLength: L.maxStringLength };
const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const count = { type: 'integer', minimum: 1, maximum: L.maxCount };
const itemStack = {
  type: 'object',
  additionalProperties: false,
  required: ['item', 'count'],
  properties: { item: key, count },
};
const chance = { type: 'number', minimum: 0, maximum: 1 };

const gameData = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'gameData',
  type: 'object',
  additionalProperties: false,
  required: ['world', 'npcs'],
  properties: {
    title: name,
    world: {
      type: 'object',
      additionalProperties: false,
      required: ['width', 'height', 'dayLength', 'baseTile', 'scatter'],
      properties: {
        width: { type: 'integer', minimum: 8, maximum: L.maxWidth },
        height: { type: 'integer', minimum: 8, maximum: L.maxHeight },
        dayLength: { type: 'integer', minimum: 20, maximum: L.maxDayLength },
        baseTile: key,
        borderTile: key,
        clearRadius: { type: 'integer', minimum: 0, maximum: 8 },
        scatter: {
          type: 'array',
          maxItems: 16,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['tile', 'chance'],
            properties: { tile: key, chance },
          },
        },
      },
    },
    npcs: {
      type: 'object',
      additionalProperties: false,
      required: ['count', 'respawnTicks'],
      properties: {
        count: { type: 'integer', minimum: 0, maximum: L.maxNpcs },
        respawnTicks: { type: 'integer', minimum: 1, maximum: L.maxRespawnTicks },
      },
    },
  },
};

const tileDef = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'name', 'color', 'walkable'],
  properties: {
    id: { type: 'integer', minimum: 0, maximum: 255 },
    name,
    color,
    walkable: { type: 'boolean' },
    buildable: { type: 'boolean' },
    health: { type: 'integer', minimum: 1, maximum: L.maxHealth },
    drops: { type: 'array', maxItems: L.maxDrops, items: itemStack },
    becomes: key,
    regrow: {
      type: 'object',
      additionalProperties: false,
      required: ['to', 'ticks'],
      properties: { to: key, ticks: { type: 'integer', minimum: 1, maximum: L.maxRegrowTicks } },
    },
    fuel: {
      type: 'object',
      additionalProperties: false,
      required: ['start', 'max', 'burnoutTo'],
      properties: {
        start: { type: 'integer', minimum: 1, maximum: L.maxFuel },
        max: { type: 'integer', minimum: 1, maximum: L.maxFuel },
        burnoutTo: key,
      },
    },
    light: { type: 'integer', minimum: 0, maximum: L.maxLight },
  },
};

const tileData = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'tileData',
  type: 'object',
  minProperties: 1,
  maxProperties: L.maxTileTypes,
  propertyNames: key,
  additionalProperties: tileDef,
};

const itemDef = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'name', 'color', 'stack'],
  properties: {
    id: { type: 'integer', minimum: 1, maximum: 255 },
    name,
    color,
    stack: { type: 'integer', minimum: 1, maximum: L.maxStack },
    fuel: { type: 'integer', minimum: 1, maximum: L.maxFuel },
    places: key,
    throwable: {
      type: 'object',
      additionalProperties: false,
      required: ['damage', 'range'],
      properties: {
        damage: { type: 'integer', minimum: 1, maximum: L.maxDamage },
        range: { type: 'integer', minimum: 1, maximum: L.maxThrowRange },
      },
    },
  },
};

const itemData = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'itemData',
  type: 'object',
  minProperties: 1,
  maxProperties: L.maxItemTypes,
  propertyNames: key,
  additionalProperties: itemDef,
};

const recipes = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'recipes',
  type: 'object',
  maxProperties: L.maxRecipes,
  propertyNames: key,
  additionalProperties: {
    type: 'object',
    additionalProperties: false,
    required: ['inputs', 'output'],
    properties: {
      inputs: { type: 'array', minItems: 1, maxItems: L.maxRecipeInputs, items: itemStack },
      output: itemStack,
    },
  },
};

const playerData = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'playerData',
  type: 'object',
  additionalProperties: false,
  required: ['player', 'npc'],
  properties: {
    player: {
      type: 'object',
      additionalProperties: false,
      required: ['maxHealth', 'moveCooldown', 'damage', 'inventorySlots', 'color', 'startInventory'],
      properties: {
        maxHealth: { type: 'integer', minimum: 1, maximum: L.maxHealth },
        moveCooldown: { type: 'integer', minimum: 0, maximum: L.maxMoveCooldown },
        damage: { type: 'integer', minimum: 1, maximum: L.maxDamage },
        inventorySlots: { type: 'integer', minimum: 1, maximum: L.maxInventorySlots },
        color,
        startInventory: { type: 'array', maxItems: L.maxInventorySlots, items: itemStack },
      },
    },
    npc: {
      type: 'object',
      additionalProperties: false,
      required: ['maxHealth', 'color', 'moveChance', 'throwChance', 'throwItem', 'drops'],
      properties: {
        maxHealth: { type: 'integer', minimum: 1, maximum: L.maxHealth },
        color,
        moveChance: chance,
        throwChance: chance,
        throwItem: key,
        drops: { type: 'array', maxItems: L.maxDrops, items: itemStack },
      },
    },
  },
};

export const SCHEMAS = { gameData, tileData, itemData, recipes, playerData };
