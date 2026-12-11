// Seedable PRNG (mulberry32). Its whole state is one uint32 held in a plain object, so it is saved
// and restored with the rest of the game state. Gameplay never uses Math.random.

export function createRng(seed) {
  return { s: seed >>> 0 };
}

export function nextU32(rng) {
  rng.s = (rng.s + 0x6d2b79f5) >>> 0;
  let t = rng.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}

/** Float in [0, 1). */
export const nextFloat = (rng) => nextU32(rng) / 4294967296;
/** Integer in [0, n). */
export const nextInt = (rng, n) => Math.floor(nextFloat(rng) * n);
export const chance = (rng, p) => nextFloat(rng) < p;
