// Save / restore of the ENTIRE simulation state, plus a schema + semantic validation of saves.
import Ajv from '../../vendor/ajv.js';
import { canonicalJSON, deepClone } from '../util/canonical.js';
import { sha256 } from '../util/sha256.js';
import { LIMITS as L, SAVE_FORMAT, SAVE_VERSION } from './config.js';
import { DIR_NAMES, ENTITY_KINDS, EVENT_TYPES } from './sim.js';
import { formatAjvError } from '../data/validate.js';

export class RestoreError extends Error {
  constructor(code, message, details = []) {
    super(message);
    this.name = 'RestoreError';
    this.code = code;
    this.details = details;
  }
}

/** State -> plain JSON (tiles packed as [type, health, owner, fuel, growEventId] to keep saves small). */
export function serializeState(s) {
  return {
    tick: s.tick,
    clock: { ...s.clock },
    rng: { s: s.rng.s },
    nextIds: { ...s.nextIds },
    grid: { w: s.grid.w, h: s.grid.h, tiles: s.grid.tiles.map((t) => [t.t, t.hp, t.owner, t.fuel, t.grow]) },
    entities: deepClone(s.entities),
    queue: deepClone(s.queue),
  };
}

export function deserializeState(j) {
  const c = deepClone(j);
  c.grid.tiles = c.grid.tiles.map(([t, hp, owner, fuel, grow]) => ({ t, hp, owner, fuel, grow }));
  return c;
}

/** SHA-256 over the canonical serialized state: equal hash <=> identical simulation state. */
export const stateHash = (state) => sha256(canonicalJSON(serializeState(state)));

/** Everything needed to recreate the game: data set reference + full state. */
export function saveGame(game, { savedAt = new Date().toISOString() } = {}) {
  return {
    format: SAVE_FORMAT,
    version: SAVE_VERSION,
    dataSet: { ...game.dataRef },
    savedAt,
    state: serializeState(game.state),
  };
}

// ---------- schema (built from the rules, so ranges match the data set the save was made with) ----------

export function buildSaveSchema(R) {
  const w = R.world.width;
  const h = R.world.height;
  const int = (min, max) => ({ type: 'integer', minimum: min, maximum: max });
  const id = int(1, L.maxTick);
  const pos = { x: int(0, w - 1), y: int(0, h - 1) };
  const hex64 = { type: 'string', pattern: '^[0-9a-f]{64}$' };
  const obj = (required, properties) => ({ type: 'object', additionalProperties: false, required, properties });
  const kindIs = (k) => ({ if: { properties: { kind: { const: k } } }, then: null });
  const itemEnum = { enum: R.itemIds };
  const stack = obj(['item', 'count'], { item: itemEnum, count: int(1, L.maxStack) });

  const player = obj(['id', 'kind', 'x', 'y', 'facing', 'health', 'cooldown', 'inventory', 'input'], {
    id, kind: { const: 'player' }, ...pos,
    facing: { enum: DIR_NAMES },
    health: int(1, R.player.maxHealth),
    cooldown: int(0, R.player.moveCooldown),
    inventory: { type: 'array', maxItems: R.player.inventorySlots, items: stack },
    input: obj(['move', 'act', 'craft', 'place', 'throw'], {
      move: { enum: [null, ...DIR_NAMES] },
      act: { type: 'boolean' },
      craft: { enum: [null, ...R.recipes.map((r) => r.key)] },
      place: { type: 'boolean' },
      throw: { type: 'boolean' },
    }),
  });
  const npc = obj(['id', 'kind', 'x', 'y', 'health'], { id, kind: { const: 'npc' }, ...pos, health: int(1, R.npc.maxHealth) });
  const item = obj(['id', 'kind', 'x', 'y', 'item', 'count'], { id, kind: { const: 'item' }, ...pos, item: itemEnum, count: int(1, L.maxCount) });
  const projectile = obj(['id', 'kind', 'x', 'y', 'dir', 'range', 'damage', 'item', 'owner'], {
    id, kind: { const: 'projectile' }, ...pos,
    dir: { enum: DIR_NAMES }, range: int(0, L.maxThrowRange), damage: int(1, L.maxDamage), item: itemEnum, owner: id,
  });
  const bodies = { player, npc, item, projectile };

  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    ...obj(['format', 'version', 'dataSet', 'savedAt', 'state'], {
      format: { const: SAVE_FORMAT },
      version: { const: SAVE_VERSION },
      dataSet: obj(['owner', 'name', 'versionId', 'contentHash'], {
        owner: { type: 'string', maxLength: 64 }, name: { type: 'string', maxLength: 64 }, versionId: hex64, contentHash: hex64,
      }),
      savedAt: { type: 'string', maxLength: 40 },
      state: obj(['tick', 'clock', 'rng', 'nextIds', 'grid', 'entities', 'queue'], {
        tick: int(0, L.maxTick),
        clock: obj(['day', 'timeOfDay'], { day: int(0, L.maxTick), timeOfDay: int(0, R.world.dayLength - 1) }),
        rng: obj(['s'], { s: int(0, 4294967295) }),
        nextIds: obj(['entity', 'event'], { entity: id, event: id }),
        grid: obj(['w', 'h', 'tiles'], {
          w: { const: w },
          h: { const: h },
          tiles: {
            type: 'array', minItems: w * h, maxItems: w * h,
            items: {
              type: 'array', minItems: 5, maxItems: 5,
              items: [
                { enum: R.tileIds },
                int(0, R.maxTileHealth),
                { anyOf: [{ type: 'null' }, id] },
                int(0, R.maxTileFuel),
                int(0, L.maxTick),
              ],
            },
          },
        }),
        entities: {
          type: 'array', maxItems: L.maxEntities,
          items: {
            type: 'object', required: ['kind'], properties: { kind: { enum: ENTITY_KINDS } },
            allOf: ENTITY_KINDS.map((k) => ({ ...kindIs(k), then: bodies[k] })),
          },
        },
        queue: {
          type: 'array', maxItems: L.maxQueue,
          items: {
            ...obj(['id', 'tick', 'type', 'data'], { id, tick: int(0, L.maxTick), type: { enum: EVENT_TYPES }, data: { type: 'object' } }),
            allOf: [
              { if: { properties: { type: { const: 'regrow' } } }, then: { properties: { data: obj(['x', 'y', 'to'], { ...pos, to: { enum: R.tileIds } }) } } },
              { if: { properties: { type: { const: 'spawnNpc' } } }, then: { properties: { data: { type: 'object', maxProperties: 0 } } } },
            ],
          },
        },
      }),
    }),
  };
}

const ajv = new Ajv({ allErrors: true, strict: false });

/**
 * Validates a save against the rules of its data set: schema (types and ranges) + invariants a
 * schema can't express (unique ids, clock matches tick, timers point at real events, ...).
 */
export function validateSave(save, R) {
  const validate = ajv.compile(buildSaveSchema(R));
  if (!validate(save)) {
    return { ok: false, errors: validate.errors.slice(0, 50).map((e) => formatAjvError('save', e)) };
  }
  const errors = [];
  const s = save.state;
  const e = (path, msg) => errors.push(`/save/state${path}: ${msg}`);

  const dl = R.world.dayLength;
  if (s.clock.day !== Math.floor(s.tick / dl) || s.clock.timeOfDay !== s.tick % dl) {
    e('/clock', `does not match tick ${s.tick}`);
  }

  const entityIds = new Set();
  let prev = 0;
  s.entities.forEach((en, i) => {
    if (entityIds.has(en.id)) e(`/entities/${i}/id`, `duplicate id ${en.id}`);
    if (en.id <= prev) e(`/entities/${i}/id`, 'entities must be sorted by id');
    if (en.id >= s.nextIds.entity) e(`/entities/${i}/id`, `id ${en.id} is not below nextIds.entity (${s.nextIds.entity})`);
    entityIds.add(en.id);
    prev = en.id;
    if (en.kind === 'player' || en.kind === 'npc') {
      const tile = s.grid.tiles[en.y * s.grid.w + en.x];
      if (!R.tilesById[tile[0]].walkable) e(`/entities/${i}`, `${en.kind} stands on a non-walkable tile`);
    }
    if (en.kind === 'player') {
      en.inventory.forEach((st, j) => {
        const it = R.itemsById[st.item];
        if (st.count > it.stack) e(`/entities/${i}/inventory/${j}/count`, `must be <= ${it.stack} (stack size of '${it.key}')`);
      });
    }
  });

  const events = new Map();
  let last = null;
  s.queue.forEach((ev, i) => {
    if (events.has(ev.id)) e(`/queue/${i}/id`, `duplicate id ${ev.id}`);
    if (ev.id >= s.nextIds.event) e(`/queue/${i}/id`, `id ${ev.id} is not below nextIds.event (${s.nextIds.event})`);
    if (ev.tick <= s.tick) e(`/queue/${i}/tick`, `event is due at ${ev.tick} but the save is already at tick ${s.tick}`);
    if (last && (ev.tick < last.tick || (ev.tick === last.tick && ev.id < last.id))) e(`/queue/${i}`, 'queue must be sorted by (tick, id)');
    events.set(ev.id, ev);
    last = ev;
  });

  s.grid.tiles.forEach(([t, hp, , fuel, grow], i) => {
    const def = R.tilesById[t];
    const at = `/grid/tiles/${i}`;
    if (hp > (def.health || 0)) e(`${at}/1`, `health ${hp} is above max ${def.health || 0} for '${def.key}'`);
    if (fuel > (def.fuel ? def.fuel.max : 0)) e(`${at}/3`, `fuel ${fuel} is above max for '${def.key}'`);
    if (def.health && hp < 1) e(`${at}/1`, `'${def.key}' must have health >= 1`);
    if (def.fuel && fuel < 1) e(`${at}/3`, `'${def.key}' must have fuel >= 1`);
    if (grow) {
      const ev = events.get(grow);
      const x = i % s.grid.w;
      const y = Math.floor(i / s.grid.w);
      if (!ev || ev.type !== 'regrow' || ev.data.x !== x || ev.data.y !== y) e(`${at}/4`, `grow timer ${grow} has no matching regrow event`);
    } else if (def.regrow) {
      e(`${at}/4`, `'${def.key}' regrows but has no grow timer`);
    }
  });
  return { ok: errors.length === 0, errors: errors.slice(0, 50) };
}

/**
 * Recreates a game from a save. Refuses if the running data version differs (tile/item type ids
 * come from the data) or if the save fails validation.
 * @param {object} save
 * @param {{ rules: object, dataRef: object }} target  the data set version the game will run on
 */
export function restoreGame(save, { rules, dataRef }) {
  if (!save || typeof save !== 'object' || save.format !== SAVE_FORMAT) {
    throw new RestoreError('NOT_A_SAVE', 'This is not a save file for this demo.');
  }
  if (save.version !== SAVE_VERSION) {
    throw new RestoreError('SAVE_VERSION', `Save format version ${save.version} is not supported (expected ${SAVE_VERSION}).`);
  }
  const d = save.dataSet || {};
  if (d.contentHash !== dataRef.contentHash) {
    const fmt = (r) => `"${r.owner}/${r.name}" @ ${String(r.versionId).slice(0, 10)} (data ${String(r.contentHash).slice(0, 10)})`;
    throw new RestoreError(
      'DATA_VERSION_MISMATCH',
      `Restore refused: this save was made with data set ${fmt(d)}, but the game is running ${fmt(dataRef)}. ` +
        'Tile and item type ids come from the data set, so restoring onto different data would silently change what ' +
        'every tile and item is. Start a game on the save\'s data version, then restore.',
    );
  }
  const v = validateSave(save, rules);
  if (!v.ok) throw new RestoreError('INVALID_SAVE', `Save failed validation:\n${v.errors.join('\n')}`, v.errors);
  return { rules, dataRef: { ...dataRef }, state: deserializeState(save.state) };
}
