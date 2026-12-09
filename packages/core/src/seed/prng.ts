import type { Faker } from '@faker-js/faker';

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

export function createPrng(_seed: number): Prng {
  throw new Error('Not implemented: createPrng');
}

export function createCellFaker(_seed: number, _referenceDate?: ReferenceDateInput): Faker {
  throw new Error('Not implemented: createCellFaker');
}

export function resolveCount(_count: CountSpec, _seed: number): number {
  throw new Error('Not implemented: resolveCount');
}

export function pickDeterministic<T>(_items: readonly T[], _seed: number): T {
  throw new Error('Not implemented: pickDeterministic');
}

export function sampleDistinctDeterministic<T>(
  _items: readonly T[],
  _count: number,
  _seed: number,
): readonly T[] {
  throw new Error('Not implemented: sampleDistinctDeterministic');
}
