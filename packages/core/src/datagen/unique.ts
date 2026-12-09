import type { ColumnMeta, TableMeta } from '../schema/types.ts';

export interface UniqueTracker {
  /** Returns true if the value(s) have not yet been claimed for this constraint key. */
  tryClaim(constraintKey: string, valueKey: string): boolean;
  reset(): void;
}

export function createUniqueTracker(): UniqueTracker {
  throw new Error('Not implemented: createUniqueTracker');
}

export function generateUniqueValue(
  _table: TableMeta,
  _column: ColumnMeta,
  _tracker: UniqueTracker,
  _generateAttempt: (attempt: number) => unknown | Promise<unknown>,
  _maxAttempts?: number,
): Promise<unknown> {
  throw new Error('Not implemented: generateUniqueValue');
}
