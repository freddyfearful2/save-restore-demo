import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_FILES } from '../src/engine/config.js';
import { MemoryDB } from '../src/store/db.js';
import { createServer } from '../src/store/server.js';
import { seedDemo } from '../src/seed.js';
import { compileRules } from '../src/engine/rules.js';
import { createGame } from '../src/engine/sim.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function defaultFiles() {
  const f = {};
  for (const n of DATA_FILES) f[n] = JSON.parse(fs.readFileSync(path.join(root, 'data/default', `${n}.json`), 'utf8'));
  return f;
}

let t = 0;
export async function seededServer() {
  const server = createServer(new MemoryDB(), { now: () => new Date(Date.UTC(2026, 11, 10, 0, 0, t++)).toISOString() });
  await seedDemo(server, defaultFiles());
  return server;
}

export const FAKE_REF = { owner: 'andrew', name: 'default', versionId: 'a'.repeat(64), contentHash: 'b'.repeat(64) };

export function newGame(seed = 1, files = defaultFiles(), dataRef = FAKE_REF) {
  return createGame({ rules: compileRules(files), dataRef, seed });
}
