import { describe, expect, it } from 'vitest';
import {
  createCellFaker,
  createPrng,
  DEFAULT_REFERENCE_DATE,
  pickDeterministic,
  resolveCount,
  resolveReferenceDate,
  sampleDistinctDeterministic,
} from './prng.ts';

describe('deterministic PRNG & isolated Faker', () => {
  it('produces identical float and int sequences for the same seed', () => {
    const a = createPrng(12345);
    const b = createPrng(12345);

    const floatsA = Array.from({ length: 10 }, () => a.next());
    const floatsB = Array.from({ length: 10 }, () => b.next());
    expect(floatsA).toEqual(floatsB);
    for (const v of floatsA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }

    const intsA = Array.from({ length: 20 }, () => a.int(5, 10));
    const intsB = Array.from({ length: 20 }, () => b.int(5, 10));
    expect(intsA).toEqual(intsB);
    for (const v of intsA) {
      expect(v).toBeGreaterThanOrEqual(5);
      expect(v).toBeLessThanOrEqual(10);
    }
  });

  it('produces distinct streams for different seeds', () => {
    const a = createPrng(1);
    const b = createPrng(2);
    expect(a.next()).not.toBe(b.next());
  });

  it('resolves fixed and ranged counts deterministically', () => {
    expect(resolveCount(7, 42)).toBe(7);
    const c1 = resolveCount({ min: 5, max: 50 }, 999);
    const c2 = resolveCount({ min: 5, max: 50 }, 999);
    expect(c1).toBe(c2);
    expect(c1).toBeGreaterThanOrEqual(5);
    expect(c1).toBeLessThanOrEqual(50);
  });

  it('picks and samples distinct elements without mutating source arrays', () => {
    const items = ['a', 'b', 'c', 'd', 'e'] as const;
    expect(pickDeterministic(items, 77)).toBe(pickDeterministic(items, 77));

    const s1 = sampleDistinctDeterministic(items, 3, 77);
    const s2 = sampleDistinctDeterministic(items, 3, 77);
    expect(s1).toEqual(s2);
    expect(s1).toHaveLength(3);
    expect(new Set(s1).size).toBe(3);
    // Clamps safely if count exceeds items length
    expect(sampleDistinctDeterministic(items, 10, 77)).toHaveLength(5);
    // Does not mutate source
    expect(items).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('creates isolated Faker instances with fixed UTC referenceDate', () => {
    const f1 = createCellFaker(4242, '2025-06-15T00:00:00.000Z');
    const f2 = createCellFaker(4242, '2025-06-15T00:00:00.000Z');
    const other = createCellFaker(9999, '2025-06-15T00:00:00.000Z');

    // Advancing `other` must never affect `f1` or `f2`
    other.person.fullName();
    other.internet.email();

    expect(f1.person.fullName()).toBe(f2.person.fullName());
    expect(f1.internet.email()).toBe(f2.internet.email());
    expect(f1.date.recent({ days: 7 }).toISOString()).toBe(
      f2.date.recent({ days: 7 }).toISOString(),
    );
  });

  it('returns defensive copies of DEFAULT_REFERENCE_DATE', () => {
    const d1 = resolveReferenceDate();
    d1.setUTCFullYear(1999);
    expect(resolveReferenceDate().toISOString()).toBe(DEFAULT_REFERENCE_DATE.toISOString());
  });
});
