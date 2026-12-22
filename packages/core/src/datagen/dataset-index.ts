import type { AnyDataset } from '../factory/dataset.ts';
import { createStableKey, type StableKey } from '../seed/stable-pick.ts';

export interface DatasetEntry {
  readonly record: Record<string, unknown>;
  readonly key: StableKey;
}

function serialize(value: unknown): string {
  if (value instanceof Date) return `date:${value.toISOString()}`;
  if (typeof value === 'object' && value !== null) return `json:${JSON.stringify(value)}`;
  return `${typeof value}:${String(value)}`;
}

/**
 * Identifies each record by the values its dataset maps to columns, so rows keep their record when
 * others are added, reordered, or given extra properties. Repeated records count separately, which
 * keeps repetition usable as a weight.
 */
export function indexDatasetRecords(
  dataset: AnyDataset,
  records: readonly Record<string, unknown>[],
): readonly DatasetEntry[] {
  const fields = Object.keys(dataset.fields).sort();
  const seen = new Map<string, number>();
  return records.map((record) => {
    const identity = JSON.stringify(fields.map((field) => [field, serialize(record[field])]));
    const occurrence = seen.get(identity) ?? 0;
    seen.set(identity, occurrence + 1);
    return { record, key: createStableKey(`${identity}#${occurrence}`) };
  });
}
