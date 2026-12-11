// Canvas renderer. Reads state + rules, never writes to them.
import { daylight, DIRS } from '../engine/sim.js';

let shade = null;

export function render(canvas, game) {
  const { rules: R, state: s } = game;
  const ts = Math.max(8, Math.floor(Math.min(768 / s.grid.w, 512 / s.grid.h)));
  const W = s.grid.w * ts;
  const H = s.grid.h * ts;
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const ctx = canvas.getContext('2d');

  // tiles
  for (let y = 0; y < s.grid.h; y++) {
    for (let x = 0; x < s.grid.w; x++) {
      const t = s.grid.tiles[y * s.grid.w + x];
      const def = R.tilesById[t.t];
      ctx.fillStyle = def.color;
      ctx.fillRect(x * ts, y * ts, ts, ts);
      if (def.health && t.hp < def.health) bar(ctx, x * ts, y * ts, ts, t.hp / def.health, '#e8e2c8');
      if (def.fuel) {
        flame(ctx, x * ts, y * ts, ts, t.fuel / def.fuel.max);
        bar(ctx, x * ts, y * ts, ts, t.fuel / def.fuel.max, '#ffb347');
      }
      if (def.regrow && t.grow) {
        ctx.fillStyle = 'rgba(255,255,255,.18)';
        ctx.fillRect(x * ts + ts * 0.4, y * ts + ts * 0.4, ts * 0.2, ts * 0.2);
      }
    }
  }
  ctx.strokeStyle = 'rgba(0,0,0,.06)';
  ctx.beginPath();
  for (let x = 0; x <= s.grid.w; x++) { ctx.moveTo(x * ts + 0.5, 0); ctx.lineTo(x * ts + 0.5, H); }
  for (let y = 0; y <= s.grid.h; y++) { ctx.moveTo(0, y * ts + 0.5); ctx.lineTo(W, y * ts + 0.5); }
  ctx.stroke();

  // entities
  for (const e of s.entities) {
    const cx = e.x * ts + ts / 2;
    const cy = e.y * ts + ts / 2;
    if (e.kind === 'item') {
      ctx.fillStyle = R.itemsById[e.item].color;
      ctx.strokeStyle = '#000';
      ctx.fillRect(cx - ts * 0.18, cy - ts * 0.18, ts * 0.36, ts * 0.36);
      ctx.strokeRect(cx - ts * 0.18 + 0.5, cy - ts * 0.18 + 0.5, ts * 0.36, ts * 0.36);
    } else if (e.kind === 'projectile') {
      ctx.fillStyle = R.itemsById[e.item].color;
      circle(ctx, cx, cy, ts * 0.14, '#000');
    } else if (e.kind === 'npc') {
      ctx.fillStyle = R.npc.color;
      circle(ctx, cx, cy, ts * 0.36, '#2a0d1c');
      if (e.health < R.npc.maxHealth) bar(ctx, e.x * ts, e.y * ts, ts, e.health / R.npc.maxHealth, '#ff6b6b');
    } else if (e.kind === 'player') {
      ctx.fillStyle = R.player.color;
      circle(ctx, cx, cy, ts * 0.4, '#3a2f00');
      const [dx, dy] = DIRS[e.facing];
      ctx.fillStyle = '#3a2f00';
      ctx.beginPath();
      ctx.arc(cx + dx * ts * 0.24, cy + dy * ts * 0.24, ts * 0.09, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.strokeRect((e.x + dx) * ts + 1.5, (e.y + dy) * ts + 1.5, ts - 3, ts - 3);
    }
  }

  // day / night: darken, then cut light holes around light-emitting tiles
  const dark = (1 - daylight(s, R)) * 0.72;
  if (dark > 0.02) {
    if (!shade) shade = document.createElement('canvas');
    shade.width = W;
    shade.height = H;
    const sc = shade.getContext('2d');
    sc.fillStyle = `rgba(8,12,40,${dark})`;
    sc.fillRect(0, 0, W, H);
    sc.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < s.grid.tiles.length; i++) {
      const t = s.grid.tiles[i];
      const def = R.tilesById[t.t];
      if (!def.light) continue;
      const lx = (i % s.grid.w) * ts + ts / 2;
      const ly = Math.floor(i / s.grid.w) * ts + ts / 2;
      const r = def.light * ts;
      const g = sc.createRadialGradient(lx, ly, 0, lx, ly, r);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      sc.fillStyle = g;
      sc.fillRect(lx - r, ly - r, r * 2, r * 2);
    }
    sc.globalCompositeOperation = 'source-over';
    ctx.drawImage(shade, 0, 0);
  }
}

function circle(ctx, x, y, r, stroke) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.lineWidth = 1;
}

function bar(ctx, x, y, ts, frac, color) {
  ctx.fillStyle = 'rgba(0,0,0,.5)';
  ctx.fillRect(x + 2, y + ts - 5, ts - 4, 3);
  ctx.fillStyle = color;
  ctx.fillRect(x + 2, y + ts - 5, (ts - 4) * Math.max(0, Math.min(1, frac)), 3);
}

function flame(ctx, x, y, ts, frac) {
  const r = ts * (0.15 + 0.2 * frac);
  ctx.fillStyle = '#ffd36b';
  ctx.beginPath();
  ctx.arc(x + ts / 2, y + ts / 2, r, 0, Math.PI * 2);
  ctx.fill();
}
