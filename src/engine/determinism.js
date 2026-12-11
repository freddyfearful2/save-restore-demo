// The determinism proof: save at tick T -> run N -> restore -> run the same N -> hashes must match.
// Inputs come from a separate seeded PRNG so both runs see exactly the same player actions.
import { createRng, chance, nextInt } from './prng.js';
import { step, DIR_NAMES } from './sim.js';
import { saveGame, restoreGame, stateHash } from './save.js';

export function scriptedInputs(seed) {
  const rng = createRng(seed);
  return (game) => {
    for (const p of game.state.entities) {
      if (p.kind !== 'player') continue;
      p.input.move = chance(rng, 0.25) ? null : DIR_NAMES[nextInt(rng, 4)];
      p.input.act = chance(rng, 0.35);
      p.input.throw = chance(rng, 0.03);
      p.input.place = chance(rng, 0.03);
      const recipes = game.rules.recipes;
      p.input.craft = recipes.length && chance(rng, 0.05) ? recipes[nextInt(rng, recipes.length)].key : null;
    }
  };
}

export function runWithInputs(game, n, feed) {
  for (let i = 0; i < n; i++) {
    if (feed) feed(game);
    step(game);
  }
}

/**
 * Runs the check on `game` (which advances N ticks). Returns hashes, PASS/FAIL and the restored game
 * (which is in the identical state, so the caller can keep playing either one).
 */
export function determinismCheck(game, n, inputSeed = 777) {
  const save = JSON.parse(JSON.stringify(saveGame(game, { savedAt: 'determinism-check' })));
  const tick = game.state.tick;
  const hashAtSave = stateHash(game.state);
  runWithInputs(game, n, scriptedInputs(inputSeed));
  const hashRun1 = stateHash(game.state);
  const restored = restoreGame(save, { rules: game.rules, dataRef: game.dataRef });
  const hashRestored = stateHash(restored.state);
  runWithInputs(restored, n, scriptedInputs(inputSeed));
  const hashRun2 = stateHash(restored.state);
  return {
    tick, n, hashAtSave, hashRestored, hashRun1, hashRun2,
    pass: hashRestored === hashAtSave && hashRun1 === hashRun2,
    game: restored,
  };
}
