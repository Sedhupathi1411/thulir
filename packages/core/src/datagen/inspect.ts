import type { AnyDataset } from '../factory/dataset.ts';
import type { ColumnMatcher } from '../factory/matcher.ts';
import type { FactoryRegistry } from '../factory/types.ts';
import type { SchemaMeta } from '../schema/types.ts';
import type { InferenceConfidence, InferenceSource } from './infer.ts';

export interface ColumnInspectEntry {
  readonly table: string;
  readonly column: string;
  readonly source: InferenceSource;
  readonly confidence: InferenceConfidence;
  readonly reason: string;
}

export interface TableInspectEntry {
  readonly table: string;
  readonly columns: readonly ColumnInspectEntry[];
  readonly highConfidenceCount: number;
  readonly lowConfidenceCount: number;
}

export interface InspectReport {
  readonly tables: readonly TableInspectEntry[];
  readonly totalColumns: number;
  readonly highConfidenceCount: number;
  readonly lowConfidenceCount: number;
  readonly lowConfidenceColumns: readonly ColumnInspectEntry[];
}

export interface InspectSchemaOptions {
  readonly factories?: FactoryRegistry;
  readonly matchers?: readonly ColumnMatcher[];
  readonly datasets?: readonly AnyDataset[];
}

export function inspectSchema(_schema: SchemaMeta, _options?: InspectSchemaOptions): InspectReport {
  throw new Error('Not implemented: inspectSchema');
}
