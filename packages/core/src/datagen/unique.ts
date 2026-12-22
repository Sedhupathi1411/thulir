import type { ColumnMeta, TableMeta } from '../schema/types.ts';

export interface UniqueTracker {
  /** Returns true if the value(s) have not yet been claimed for this constraint key. */
  tryClaim(constraintKey: string, valueKey: string): boolean;
  isClaimed(constraintKey: string, valueKey: string): boolean;
  reset(): void;
}

export function createUniqueTracker(): UniqueTracker {
  const claimed = new Map<string, Set<string>>();

  return {
    tryClaim(constraintKey: string, valueKey: string): boolean {
      let values = claimed.get(constraintKey);
      if (!values) {
        values = new Set<string>();
        claimed.set(constraintKey, values);
      }
      if (values.has(valueKey)) {
        return false;
      }
      values.add(valueKey);
      return true;
    },
    isClaimed(constraintKey: string, valueKey: string): boolean {
      return claimed.get(constraintKey)?.has(valueKey) ?? false;
    },
    reset(): void {
      claimed.clear();
    },
  };
}

export function serializeUniqueValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (value instanceof Date) return `date:${value.toISOString()}`;
  if (typeof value === 'string') return `str:${value}`;
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return `${typeof value}:${String(value)}`;
  }
  return `json:${JSON.stringify(value)}`;
}

export async function generateUniqueValue(
  table: TableMeta,
  column: ColumnMeta,
  tracker: UniqueTracker,
  generateAttempt: (attempt: number) => unknown | Promise<unknown>,
  maxAttempts = 64,
): Promise<unknown> {
  const constraintKey = `${table.name}.${column.name}`;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidate = await generateAttempt(attempt);
    if (candidate === null || candidate === undefined) {
      return candidate;
    }
    if (tracker.tryClaim(constraintKey, serializeUniqueValue(candidate))) {
      return candidate;
    }
  }

  throw new Error(
    `Failed to generate a unique value for "${table.name}.${column.name}" after ${maxAttempts} attempts. It may allow fewer different values than the rows you asked for.`,
  );
}
