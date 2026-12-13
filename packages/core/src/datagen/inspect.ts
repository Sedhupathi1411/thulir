import { type AnyDataset, matchDataset } from '../factory/dataset.ts';
import { type ColumnMatcher, type MatcherPattern, matchColumn } from '../factory/matcher.ts';
import type { FactoryDefinition, FactoryRegistry } from '../factory/types.ts';
import type { ColumnMeta, SchemaMeta } from '../schema/types.ts';
import { type InferenceConfidence, type InferenceSource, resolveBuiltinRule } from './infer.ts';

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

function hasFactoryRule(factory: FactoryDefinition | undefined, column: ColumnMeta): boolean {
  if (!factory) return false;

  for (let i = factory.activeTraits.length - 1; i >= 0; i--) {
    const traitName = factory.activeTraits[i];
    if (!traitName) continue;
    const traitRules = factory.traits[traitName];
    if (!traitRules) continue;
    if (column.propertyName in traitRules || column.name in traitRules) {
      return true;
    }
  }

  return column.propertyName in factory.columns || column.name in factory.columns;
}

function formatMatcherPattern(pattern: MatcherPattern): string {
  if (typeof pattern === 'string') return JSON.stringify(pattern);
  if (pattern instanceof RegExp) return String(pattern);
  return 'predicate';
}

/**
 * Statically analyzes every table & column using the exact same precedence as runtime:
 * `factory` -> `matcher` -> `dataset` -> `resolveBuiltinRule`.
 */
export function inspectSchema(schema: SchemaMeta, options?: InspectSchemaOptions): InspectReport {
  const factories = options?.factories;
  const matchers = options?.matchers ?? [];
  const datasets = options?.datasets ?? [];

  const tables: TableInspectEntry[] = [];
  const lowConfidenceColumns: ColumnInspectEntry[] = [];
  let totalColumns = 0;
  let totalHigh = 0;
  let totalLow = 0;

  for (const table of schema.tables.values()) {
    const factory = factories?.get(table.name);
    const columnEntries: ColumnInspectEntry[] = [];
    let tableHigh = 0;
    let tableLow = 0;

    for (const column of table.columns) {
      let entry: ColumnInspectEntry;

      if (hasFactoryRule(factory, column)) {
        entry = {
          table: table.name,
          column: column.propertyName,
          source: 'factory',
          confidence: 'high',
          reason: 'explicit factory rule',
        };
      } else {
        const matched = matchers.length > 0 ? matchColumn(table, column, matchers) : undefined;
        if (matched) {
          entry = {
            table: table.name,
            column: column.propertyName,
            source: 'matcher',
            confidence: 'high',
            reason: matched.name
              ? `matcher "${matched.name}"`
              : `project matcher (${formatMatcherPattern(matched.match)})`,
          };
        } else {
          const dsMatch = datasets.length > 0 ? matchDataset(table, column, datasets) : undefined;
          if (dsMatch) {
            entry = {
              table: table.name,
              column: column.propertyName,
              source: 'dataset',
              confidence: 'high',
              reason: `dataset "${dsMatch.dataset.name}" (${dsMatch.fieldKey})`,
            };
          } else {
            const builtin = resolveBuiltinRule(table, column);
            entry = {
              table: table.name,
              column: column.propertyName,
              source: builtin.source,
              confidence: builtin.confidence,
              reason: builtin.reason,
            };
          }
        }
      }

      columnEntries.push(entry);
      totalColumns++;
      if (entry.confidence === 'high') {
        tableHigh++;
        totalHigh++;
      } else {
        tableLow++;
        totalLow++;
        lowConfidenceColumns.push(entry);
      }
    }

    tables.push({
      table: table.name,
      columns: columnEntries,
      highConfidenceCount: tableHigh,
      lowConfidenceCount: tableLow,
    });
  }

  return {
    tables,
    totalColumns,
    highConfidenceCount: totalHigh,
    lowConfidenceCount: totalLow,
    lowConfidenceColumns,
  };
}
