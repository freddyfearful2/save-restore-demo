// Seeds the demo DB with accounts and data sets so there is history to look at.
// Fixed timestamps make the seeded version ids identical on every machine.
import { deepClone } from './util/canonical.js';

export const ACCOUNTS = ['andrew', 'alice', 'bob'];

export async function seedDemo(server, defaultFiles) {
  const at = (d) => `2026-12-0${d}T12:00:00.000Z`;
  const must = (r) => {
    if (!r.ok) throw new Error('seed failed: ' + r.errors.map((e) => e.message).join('; '));
    return r.version;
  };

  // andrew/default: the default data set (Andrew's), two versions
  const v1 = must(await server.commit({
    account: 'andrew', name: 'default', parent: null, message: 'Initial default data set', files: defaultFiles, _createdAt: at(1),
  }));
  const f2 = deepClone(defaultFiles);
  f2.tileData.stump.regrow.ticks = 100;
  const v2 = must(await server.commit({
    account: 'andrew', name: 'default', parent: v1.id, message: 'Trees regrow faster (150 -> 100 ticks)', files: f2, _createdAt: at(2),
  }));

  // alice forks Andrew's data set and makes a bigger, denser forest
  server.fork({ account: 'alice', fromOwner: 'andrew', fromName: 'default', versionId: v2.id, name: 'big-forest' });
  const f3 = deepClone(f2);
  f3.gameData.title = "Alice's big forest";
  f3.gameData.world.width = 48;
  f3.gameData.world.height = 32;
  f3.gameData.world.scatter[0].chance = 0.22;
  must(await server.commit({
    account: 'alice', name: 'big-forest', parent: v2.id, message: 'Bigger map, denser forest', files: f3, _createdAt: at(3),
  }));

  // bob forks the original version and makes a rocky, hostile map
  server.fork({ account: 'bob', fromOwner: 'andrew', fromName: 'default', versionId: v1.id, name: 'rocky' });
  const f4 = deepClone(defaultFiles);
  f4.gameData.title = "Bob's rocky badlands";
  f4.gameData.world.scatter[1].chance = 0.14;
  f4.gameData.npcs.count = 6;
  f4.playerData.npc.throwChance = 0.05;
  must(await server.commit({
    account: 'bob', name: 'rocky', parent: v1.id, message: 'More rocks and angrier wanderers', files: f4, _createdAt: at(4),
  }));
}
