import { base, en, Faker, type Randomizer } from '@faker-js/faker';

export interface CountRange {
  readonly min: number;
  readonly max: number;
}

export type CountSpec = number | CountRange;

export interface Prng {
  /** Returns a deterministic floating-point number in [0, 1). */
  next(): number;
  /** Returns a deterministic integer in [min, max] (inclusive). */
  int(min: number, max: number): number;
  /** Deterministically picks one element from a non-empty array. */
  pick<T>(items: readonly T[]): T;
  /** Deterministically samples `count` distinct elements without replacement. */
  sampleDistinct<T>(items: readonly T[], count: number): readonly T[];
}

export type ReferenceDateInput = Date | string;

/** Fixed UTC reference date so `faker.date.*` stays deterministic across days and machines. */
export const DEFAULT_REFERENCE_DATE = new Date('2025-01-01T00:00:00.000Z');

export function resolveReferenceDate(referenceDate?: ReferenceDateInput): Date {
  if (referenceDate === undefined) {
    return new Date(DEFAULT_REFERENCE_DATE.getTime());
  }
  const date =
    typeof referenceDate === 'string' ? new Date(referenceDate) : new Date(referenceDate.getTime());
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid referenceDate: ${String(referenceDate)}`);
  }
  return date;
}

function createMulberry32(initialSeed: number): { next(): number; reseed(seed: number): void } {
  let state = initialSeed >>> 0;

  return {
    next(): number {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    reseed(seed: number): void {
      state = seed >>> 0;
    },
  };
}

export function createPrng(seed: number): Prng {
  const core = createMulberry32(seed);

  const next = (): number => core.next();

  const int = (min: number, max: number): number => {
    if (!Number.isInteger(min) || !Number.isInteger(max)) {
      throw new RangeError(`PRNG int bounds must be integers (got min=${min}, max=${max})`);
    }
    if (min > max) {
      throw new RangeError(`PRNG int min (${min}) cannot exceed max (${max})`);
    }
    if (min === max) {
      return min;
    }
    return min + Math.floor(next() * (max - min + 1));
  };

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new Error('Cannot pick from an empty array');
    }
    return items[int(0, items.length - 1)] as T;
  };

  const sampleDistinct = <T>(items: readonly T[], count: number): readonly T[] => {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(`sampleDistinct count must be a non-negative integer (got ${count})`);
    }
    const targetCount = Math.min(count, items.length);
    if (targetCount === 0) {
      return [];
    }
    const copy = items.slice();
    for (let i = 0; i < targetCount; i++) {
      const swapIndex = int(i, copy.length - 1);
      const tmp = copy[i] as T;
      copy[i] = copy[swapIndex] as T;
      copy[swapIndex] = tmp;
    }
    return copy.slice(0, targetCount);
  };

  return { next, int, pick, sampleDistinct };
}

export interface ReusableFaker {
  readonly faker: Faker;
  /** Restores the exact state of a new Faker with this seed and reference date. */
  reset(seed: number, referenceDate?: ReferenceDateInput): void;
}

/** Building a Faker costs far more than using one, so a run resets a few instead of building many. */
export function createReusableFaker(): ReusableFaker {
  const core = createMulberry32(0);

  const randomizer: Randomizer = {
    next: () => core.next(),
    seed: (newSeed: number | number[]) => {
      if (Array.isArray(newSeed)) {
        let combined = 0;
        for (const part of newSeed) {
          combined = (Math.imul(combined, 31) + (part >>> 0)) >>> 0;
        }
        core.reseed(combined);
      } else {
        core.reseed(newSeed);
      }
    },
  };

  const faker = new Faker({
    locale: [en, base],
    randomizer,
  });
  return {
    faker,
    reset(seed, referenceDate) {
      core.reseed(seed);
      faker.setDefaultRefDate(resolveReferenceDate(referenceDate));
    },
  };
}

export function createCellFaker(seed: number, referenceDate?: ReferenceDateInput): Faker {
  const { faker, reset } = createReusableFaker();
  reset(seed, referenceDate);
  return faker;
}

export function resolveCount(count: CountSpec, seed: number): number {
  if (typeof count === 'number') {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(`Count must be a non-negative integer (got ${count})`);
    }
    return count;
  }
  if (!Number.isInteger(count.min) || !Number.isInteger(count.max)) {
    throw new RangeError(
      `Count range bounds must be integers (got min=${count.min}, max=${count.max})`,
    );
  }
  if (count.min < 0 || count.min > count.max) {
    throw new RangeError(`Invalid count range { min: ${count.min}, max: ${count.max} }`);
  }
  return createPrng(seed).int(count.min, count.max);
}
