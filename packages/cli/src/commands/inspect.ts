import type { ColumnInspectEntry, InspectReport } from '@thulir/core';
import { hasSeedEntry, loadSchemaDirectly, loadWorkspace } from '../loader.ts';

export interface InspectCommandOptions {
  readonly cwd?: string;
  readonly schema?: string;
  readonly json?: boolean;
  readonly lowOnly?: boolean;
}

function padRight(value: string, width: number): string {
  return value.length >= width ? value : `${value}${' '.repeat(width - value.length)}`;
}

export function formatInspectReport(report: InspectReport, lowOnly = false): string {
  const rows: ColumnInspectEntry[] = lowOnly
    ? [...report.lowConfidenceColumns]
    : report.tables.flatMap((t) => [...t.columns]);

  if (rows.length === 0) {
    return lowOnly
      ? `All ${report.totalColumns} column(s) across ${report.tables.length} table(s) have high confidence.`
      : 'No tables or columns found in schema.';
  }

  const headers = {
    table: 'TABLE',
    column: 'COLUMN',
    source: 'SOURCE',
    confidence: 'CONFIDENCE',
    reason: 'REASON',
  };

  const wTable = Math.max(headers.table.length, ...rows.map((r) => r.table.length));
  const wCol = Math.max(headers.column.length, ...rows.map((r) => r.column.length));
  const wSource = Math.max(headers.source.length, ...rows.map((r) => r.source.length));
  const wConf = Math.max(headers.confidence.length, ...rows.map((r) => r.confidence.length));

  const lines: string[] = [
    `${padRight(headers.table, wTable)}  ${padRight(headers.column, wCol)}  ${padRight(headers.source, wSource)}  ${padRight(headers.confidence, wConf)}  ${headers.reason}`,
    `${'-'.repeat(wTable)}  ${'-'.repeat(wCol)}  ${'-'.repeat(wSource)}  ${'-'.repeat(wConf)}  ${'-'.repeat(24)}`,
  ];

  for (const r of rows) {
    lines.push(
      `${padRight(r.table, wTable)}  ${padRight(r.column, wCol)}  ${padRight(r.source, wSource)}  ${padRight(r.confidence, wConf)}  ${r.reason}`,
    );
  }

  lines.push(
    '',
    `Summary: ${report.highConfidenceCount}/${report.totalColumns} high confidence, ${report.lowConfidenceCount} low confidence.`,
  );

  return lines.join('\n');
}

export async function executeInspectCommand(options?: InspectCommandOptions): Promise<number> {
  const cwd = options?.cwd;
  const report =
    options?.schema || !(await hasSeedEntry(cwd))
      ? (await loadSchemaDirectly(cwd, options?.schema)).thulir.inspect()
      : (await loadWorkspace(cwd)).thulir.inspect();
  const lowOnly = options?.lowOnly ?? false;

  if (options?.json) {
    const payload = lowOnly
      ? {
          totalColumns: report.totalColumns,
          highConfidenceCount: report.highConfidenceCount,
          lowConfidenceCount: report.lowConfidenceCount,
          lowConfidenceColumns: report.lowConfidenceColumns,
        }
      : report;
    console.log(JSON.stringify(payload, null, 2));
    return 0;
  }

  console.log(formatInspectReport(report, lowOnly));
  return 0;
}
