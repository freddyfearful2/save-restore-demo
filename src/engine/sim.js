// The simulation. Pure functions over a plain-JSON `state`, driven only by `rules` (from the data set),
// player inputs stored IN the state, and the seeded PRNG stored IN the state. No Math.random, no
// wall-clock time, no Maps/Sets in state: so a saved state restores and replays bit-for-bit.
import { createRng, nextFloat, nextInt, chance } from './prng.js';

export const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
export const DIR_NAMES = ['up', 'down', 'left', 'right'];
export const EVENT_TYPES = ['regrow', 'spawnNpc'];
export const ENTITY_KINDS = ['player', 'npc', 'item', 'projectile'];

export const emptyInput = () => ({ move: null, act: false, craft: null, place: false, throw: false });

// ---------- game creation ----------

/**
 * @param {{rules: object, dataRef: {owner:string,name:string,versionId:string,contentHash:string}, seed: number}} opts
 */
export function createGame({ rules, dataRef, seed }) {
  const W = rules.world.width;
  const H = rules.world.height;
  const state = {
    tick: 0,
    clock: { day: 0, timeOfDay: 0 },
    rng: createRng(seed),
    nextIds: { entity: 1, event: 1 },
    grid: { w: W, h: H, tiles: new Array(W * H).fill(null) },
    entities: [],
    queue: [],
  };
  const game = { rules, dataRef, state };
  const world = rules.world;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let key = world.baseTile;
      const border = x === 0 || y === 0 || x === W - 1 || y === H - 1;
      if (border && world.borderTile) key = world.borderTile;
      else {
        const r = nextFloat(state.rng);
        let acc = 0;
        for (const s of world.scatter) {
          acc += s.chance;
          if (r < acc) { key = s.tile; break; }
        }
      }
      setTile(game, x, y, rules.tiles[key]);
    }
  }
  const cx = Math.floor(W / 2);
  const cy = Math.floor(H / 2);
  const rad = world.clearRadius ?? 1;
  for (let y = cy - rad; y <= cy + rad; y++) {
    for (let x = cx - rad; x <= cx + rad; x++) {
      if (x > 0 && y > 0 && x < W - 1 && y < H - 1) setTile(game, x, y, rules.tiles[world.baseTile]);
    }
  }
  addPlayer(game, cx, cy);
  for (let i = 0; i < rules.npcs.count; i++) spawnNpc(game);
  return game;
}

export function addPlayer(game, x, y) {
  const { rules: R, state: s } = game;
  const p = {
    id: s.nextIds.entity++,
    kind: 'player',
    x, y,
    facing: 'down',
    health: R.player.maxHealth,
    cooldown: 0,
    inventory: [],
    input: emptyInput(),
  };
  for (const st of R.player.startInventory) addItem(R, p.inventory, R.items[st.item], st.count);
  s.entities.push(p);
  return p;
}

// ---------- helpers ----------

export const inBounds = (s, x, y) => x >= 0 && y >= 0 && x < s.grid.w && y < s.grid.h;
export const tileAt = (s, x, y) => s.grid.tiles[y * s.grid.w + x];
const isBlocker = (e) => !e.dead && (e.kind === 'player' || e.kind === 'npc');
export const blockerAt = (s, x, y) => s.entities.find((e) => isBlocker(e) && e.x === x && e.y === y) || null;

function walkable(game, x, y) {
  const s = game.state;
  return inBounds(s, x, y) && game.rules.tilesById[tileAt(s, x, y).t].walkable;
}

function schedule(s, tick, type, data) {
  const ev = { id: s.nextIds.event++, tick, type, data };
  let i = s.queue.findIndex((q) => q.tick > tick); // keep (tick, id) order; new id is the largest
  if (i < 0) i = s.queue.length;
  s.queue.splice(i, 0, ev);
  return ev.id;
}

function cancelEvent(s, id) {
  const i = s.queue.findIndex((q) => q.id === id);
  if (i >= 0) s.queue.splice(i, 1);
}

export function setTile(game, x, y, def, owner = null) {
  const s = game.state;
  const i = y * s.grid.w + x;
  const prev = s.grid.tiles[i];
  if (prev && prev.grow) cancelEvent(s, prev.grow);
  const tile = { t: def.id, hp: def.health || 0, owner, fuel: def.fuel ? def.fuel.start : 0, grow: 0 };
  s.grid.tiles[i] = tile;
  if (def.regrow) {
    tile.grow = schedule(s, s.tick + def.regrow.ticks, 'regrow', { x, y, to: game.rules.tiles[def.regrow.to].id });
  }
}

export function countItem(inv, itemId) {
  return inv.reduce((a, st) => a + (st.item === itemId ? st.count : 0), 0);
}

/** Adds items respecting stack size and slot count; returns how many did not fit. */
export function addItem(R, inv, itemDef, count) {
  let left = count;
  for (const st of inv) {
    if (left === 0) break;
    if (st.item !== itemDef.id) continue;
    const n = Math.min(left, itemDef.stack - st.count);
    st.count += n;
    left -= n;
  }
  while (left > 0 && inv.length < R.player.inventorySlots) {
    const n = Math.min(left, itemDef.stack);
    inv.push({ item: itemDef.id, count: n });
    left -= n;
  }
  return left;
}

function removeItem(inv, itemId, count) {
  let left = count;
  for (let i = inv.length - 1; i >= 0 && left > 0; i--) {
    if (inv[i].item !== itemId) continue;
    const n = Math.min(left, inv[i].count);
    inv[i].count -= n;
    left -= n;
    if (inv[i].count === 0) inv.splice(i, 1);
  }
}

function spawnItem(game, x, y, itemDef, count) {
  const s = game.state;
  s.entities.push({ id: s.nextIds.entity++, kind: 'item', x, y, item: itemDef.id, count });
}

function spawnDrops(game, x, y, drops) {
  for (const d of drops || []) spawnItem(game, x, y, game.rules.items[d.item], d.count);
}

function findFreeTile(game) {
  const s = game.state;
  for (let tries = 0; tries < 50; tries++) {
    const x = nextInt(s.rng, s.grid.w);
    const y = nextInt(s.rng, s.grid.h);
    if (walkable(game, x, y) && !blockerAt(s, x, y)) return [x, y];
  }
  return null;
}

function spawnNpc(game) {
  const s = game.state;
  const at = findFreeTile(game);
  if (!at) return;
  s.entities.push({ id: s.nextIds.entity++, kind: 'npc', x: at[0], y: at[1], health: game.rules.npc.maxHealth });
}

function spawnProjectile(game, owner, dir, itemDef) {
  const s = game.state;
  s.entities.push({
    id: s.nextIds.entity++,
    kind: 'projectile',
    x: owner.x,
    y: owner.y,
    dir,
    range: itemDef.throwable.range,
    damage: itemDef.throwable.damage,
    item: itemDef.id,
    owner: owner.id,
  });
}

function damage(game, target, amount) {
  const { rules: R, state: s } = game;
  target.health -= amount;
  if (target.health > 0) return;
  if (target.kind === 'npc') {
    target.dead = true;
    spawnDrops(game, target.x, target.y, R.npc.drops);
    schedule(s, s.tick + R.npcs.respawnTicks, 'spawnNpc', {});
  } else {
    // players respawn in the middle of the map with full health and keep their inventory
    target.health = R.player.maxHealth;
    const cx = Math.floor(s.grid.w / 2);
    const cy = Math.floor(s.grid.h / 2);
    if (walkable(game, cx, cy) && !blockerAt(s, cx, cy)) { target.x = cx; target.y = cy; }
  }
}

function tryMove(game, e, dir) {
  const [dx, dy] = DIRS[dir];
  const nx = e.x + dx;
  const ny = e.y + dy;
  if (!walkable(game, nx, ny) || blockerAt(game.state, nx, ny)) return false;
  e.x = nx;
  e.y = ny;
  return true;
}

// ---------- per-entity updates ----------

function updatePlayer(game, p) {
  const { rules: R, state: s } = game;
  const inp = p.input;
  if (p.cooldown > 0) p.cooldown--;
  if (inp.move && p.cooldown === 0) {
    p.facing = inp.move;
    if (tryMove(game, p, inp.move)) {
      p.cooldown = R.player.moveCooldown;
      for (const it of s.entities) {
        if (it.kind !== 'item' || it.dead || it.x !== p.x || it.y !== p.y) continue;
        const left = addItem(R, p.inventory, R.itemsById[it.item], it.count);
        if (left === 0) it.dead = true;
        else it.count = left;
      }
    }
  }
  const [dx, dy] = DIRS[p.facing];
  const fx = p.x + dx;
  const fy = p.y + dy;
  const facingOk = inBounds(s, fx, fy);

  if (inp.act && facingOk) {
    const npc = blockerAt(s, fx, fy);
    const tile = tileAt(s, fx, fy);
    const def = R.tilesById[tile.t];
    if (npc && npc.kind === 'npc') {
      damage(game, npc, R.player.damage);
    } else if (def.health) {
      tile.hp -= R.player.damage;
      if (tile.hp <= 0) {
        spawnDrops(game, fx, fy, def.drops);
        setTile(game, fx, fy, R.tiles[def.becomes]);
      }
    } else if (def.fuel && tile.fuel > 0) {
      const st = p.inventory.find((x) => R.itemsById[x.item].fuel);
      if (st && tile.fuel < def.fuel.max) {
        const fuel = R.itemsById[st.item].fuel;
        removeItem(p.inventory, st.item, 1);
        tile.fuel = Math.min(def.fuel.max, tile.fuel + fuel);
      }
    }
  }

  if (inp.craft !== null) {
    const r = R.recipes.find((x) => x.key === inp.craft);
    if (r && r.inputs.every((i) => countItem(p.inventory, R.items[i.item].id) >= i.count)) {
      const trial = JSON.parse(JSON.stringify(p.inventory));
      for (const i of r.inputs) removeItem(trial, R.items[i.item].id, i.count);
      if (addItem(R, trial, R.items[r.output.item], r.output.count) === 0) p.inventory = trial;
    }
  }

  if (inp.place && facingOk) {
    const st = p.inventory.find((x) => R.itemsById[x.item].places);
    const tile = tileAt(s, fx, fy);
    const occupied = s.entities.some((e) => !e.dead && e.kind !== 'projectile' && e.x === fx && e.y === fy);
    if (st && R.tilesById[tile.t].buildable && !occupied) {
      const placeDef = R.tiles[R.itemsById[st.item].places];
      removeItem(p.inventory, st.item, 1);
      setTile(game, fx, fy, placeDef, p.id);
    }
  }

  if (inp.throw) {
    const st = p.inventory.find((x) => R.itemsById[x.item].throwable);
    if (st) {
      removeItem(p.inventory, st.item, 1);
      spawnProjectile(game, p, p.facing, R.itemsById[st.item]);
    }
  }
  // one-shot actions are consumed; `move` is a held key and stays until the client changes it
  inp.act = false;
  inp.craft = null;
  inp.place = false;
  inp.throw = false;
}

function updateNpc(game, n) {
  const { rules: R, state: s } = game;
  if (chance(s.rng, R.npc.moveChance)) tryMove(game, n, DIR_NAMES[nextInt(s.rng, 4)]);
  if (chance(s.rng, R.npc.throwChance)) {
    spawnProjectile(game, n, DIR_NAMES[nextInt(s.rng, 4)], R.items[R.npc.throwItem]);
  }
}

function updateProjectile(game, pr) {
  const s = game.state;
  const [dx, dy] = DIRS[pr.dir];
  const nx = pr.x + dx;
  const ny = pr.y + dy;
  if (!walkable(game, nx, ny)) { pr.dead = true; return; }
  pr.x = nx;
  pr.y = ny;
  const hit = blockerAt(s, nx, ny);
  if (hit && hit.id !== pr.owner) {
    damage(game, hit, pr.damage);
    pr.dead = true;
    return;
  }
  pr.range--;
  if (pr.range <= 0) pr.dead = true;
}

function runEvent(game, ev) {
  const s = game.state;
  if (ev.type === 'regrow') {
    const { x, y, to } = ev.data;
    const tile = tileAt(s, x, y);
    if (tile.grow !== ev.id) return; // stale (tile was replaced); normally cancelled already
    tile.grow = 0;
    const def = game.rules.tilesById[to];
    if (!def.walkable && blockerAt(s, x, y)) {
      tile.grow = schedule(s, s.tick + 10, 'regrow', ev.data); // someone is standing there: try later
      return;
    }
    setTile(game, x, y, def);
  } else if (ev.type === 'spawnNpc') {
    spawnNpc(game);
  }
}

// ---------- the tick ----------

export function step(game) {
  const { rules: R, state: s } = game;
  s.tick += 1;
  const dl = R.world.dayLength;
  s.clock.day = Math.floor(s.tick / dl);
  s.clock.timeOfDay = s.tick % dl;

  // 1. scheduled game updates due this tick, in (tick, id) order
  while (s.queue.length && s.queue[0].tick <= s.tick) runEvent(game, s.queue.shift());

  // 2. tile timers (fuel burns down)
  for (let i = 0; i < s.grid.tiles.length; i++) {
    const tile = s.grid.tiles[i];
    if (tile.fuel > 0) {
      tile.fuel--;
      if (tile.fuel === 0) {
        const def = R.tilesById[tile.t];
        setTile(game, i % s.grid.w, Math.floor(i / s.grid.w), R.tiles[def.fuel.burnoutTo]);
      }
    }
  }

  // 3. entities in id order (array is kept sorted by id; new entities act from next tick)
  for (const e of s.entities.slice()) {
    if (e.dead) continue;
    if (e.kind === 'player') updatePlayer(game, e);
    else if (e.kind === 'npc') updateNpc(game, e);
    else if (e.kind === 'projectile') updateProjectile(game, e);
  }
  s.entities = s.entities.filter((e) => !e.dead);
}

export function run(game, n) {
  for (let i = 0; i < n; i++) step(game);
}

/** 0 = midnight dark, 1 = full day. Tick 0 is morning. Presentation only. */
export function daylight(state, rules) {
  const phase = state.clock.timeOfDay / rules.world.dayLength;
  return 0.5 + 0.5 * Math.cos(2 * Math.PI * (phase - 0.25));
}
