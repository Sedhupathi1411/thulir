import { hashSegments } from './hash.ts';

/** A candidate's own identity, split into two 32-bit halves. Independent of its list position. */
export interface StableKey {
  readonly lo: number;
  readonly hi: number;
}

export function createStableKey(identity: string): StableKey {
  const h = hashSegments(['candidate', identity]);
  return { lo: Number(h & 0xffffffffn), hi: Number(h >> 32n) };
}

function mix32(value: number): number {
  let h = value | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The candidate with the highest score is the pick for this seed. */
export function stableScore(seed: number, lo: number, hi: number): number {
  return mix32(mix32(seed ^ lo) ^ hi);
}

/**
 * Picks up to `count` distinct items by rendezvous hashing: every item gets a score from
 * (seed, own identity) and the highest scores win. Growing a list from n to n+1 items therefore
 * changes about 1 in n+1 picks, always to the new item, where indexing by a random number would
 * reshuffle most of them.
 */
export function pickStable<T>(
  items: readonly T[],
  count: number,
  seed: number,
  keyOf: (item: T) => StableKey,
): readonly T[] {
  const scoreOf = (item: T): number => {
    const { lo, hi } = keyOf(item);
    return stableScore(seed, lo, hi);
  };

  if (count === 1) {
    let best: T | undefined;
    let bestScore = -1;
    for (const item of items) {
      const score = scoreOf(item);
      if (score > bestScore) {
        best = item;
        bestScore = score;
      }
    }
    return bestScore === -1 ? [] : [best as T];
  }

  return items
    .map((item) => ({ item, score: scoreOf(item) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(0, count))
    .map(({ item }) => item);
}
