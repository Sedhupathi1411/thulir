import { describe, expect, it } from 'vitest';
import { defineDataset } from '../factory/dataset.ts';
import { pickStable } from '../seed/stable-pick.ts';
import { indexDatasetRecords } from './dataset-index.ts';

const cities = Array.from({ length: 12 }, (_, i) => ({ city: `City ${i}`, country: `C${i % 3}` }));
const dataset = defineDataset({
  name: 'geo',
  fields: { city: 'city', country: 'country' },
  records: cities,
});
const seeds = Array.from({ length: 5_000 }, (_, i) => Math.imul(i + 1, 0x9e3779b1) >>> 0);
const picks = (records: readonly Record<string, unknown>[]) => {
  const entries = indexDatasetRecords(dataset, records);
  return seeds.map((seed) => pickStable(entries, 1, seed, (e) => e.key)[0]?.record.city);
};

describe('indexDatasetRecords', () => {
  it('moves only a small share of rows, to the new record, when one is added', () => {
    const before = picks(cities);
    const after = picks([{ city: 'New', country: 'C9' }, ...cities]);
    const moved = after.filter((city, i) => city !== before[i]);
    expect(moved.every((city) => city === 'New')).toBe(true);
    expect(moved.length / seeds.length).toBeLessThan(0.1);
  });

  it('ignores record order and properties that are not mapped to a column', () => {
    const changed = [...cities].reverse().map((c) => ({ ...c, population: 1 }));
    expect(picks(changed)).toEqual(picks(cities));
  });

  it('lets repeated records act as weights', () => {
    const weighted = picks([...cities, cities[0] as (typeof cities)[0]]);
    const share = weighted.filter((city) => city === 'City 0').length / seeds.length;
    expect(share).toBeGreaterThan(0.13);
    expect(share).toBeLessThan(0.18);
  });
});
