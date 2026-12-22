import { describe, expect, it } from 'vitest';
import { createStableKey, pickStable } from './stable-pick.ts';

const items = (n: number) => Array.from({ length: n }, (_, i) => `users/#${i}`);
const seeds = Array.from({ length: 10_000 }, (_, i) => Math.imul(i + 1, 0x9e3779b1) >>> 0);
const pickOne = (list: readonly string[], seed: number) =>
  pickStable(list, 1, seed, createStableKey)[0] as string;

describe('pickStable', () => {
  it('only moves picks to the added item, and about 1 in n+1 of them', () => {
    const before = items(9);
    const after = items(10);
    const moved = seeds.filter((s) => pickOne(before, s) !== pickOne(after, s));
    expect(moved.every((s) => pickOne(after, s) === 'users/#9')).toBe(true);
    expect(moved.length / seeds.length).toBeGreaterThan(0.08);
    expect(moved.length / seeds.length).toBeLessThan(0.12);
  });

  it('spreads picks evenly and ignores list order', () => {
    const list = items(10);
    const counts = new Map<string, number>();
    for (const seed of seeds) {
      const picked = pickOne(list, seed);
      expect(pickOne([...list].reverse(), seed)).toBe(picked);
      counts.set(picked, (counts.get(picked) ?? 0) + 1);
    }
    expect(counts.size).toBe(10);
    for (const n of counts.values()) expect(Math.abs(n - 1000)).toBeLessThan(150);
  });

  it('samples distinct items, clamps to the list size, and handles empty lists', () => {
    const sample = pickStable(items(8), 3, 42, createStableKey);
    expect(new Set(sample).size).toBe(3);
    expect(pickStable(items(3), 10, 42, createStableKey)).toHaveLength(3);
    expect(pickStable([], 1, 42, createStableKey)).toEqual([]);
    // Adding one item can replace at most one of the sampled items
    const grown = pickStable(items(9), 3, 42, createStableKey);
    expect(sample.filter((i) => !grown.includes(i)).length).toBeLessThanOrEqual(1);
  });
});
