import type { SeedMode, SeedSummary, SeedValue } from '@thulir/core';
import { loadWorkspace } from '../loader.ts';
import { checkProductionTarget } from '../prod-guard.ts';

export interface RunCommandOptions {
  readonly scenario: string;
  readonly mode?: SeedMode;
  readonly seed?: SeedValue;
  readonly dryRun?: boolean;
  readonly allowProd?: boolean;
  readonly showSamples?: boolean;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export function formatSeedSummary(summary: SeedSummary, label: string): string {
  const lines: string[] = [
    `${label} (seed: ${String(summary.rootSeed)}, total rows: ${summary.totalRows})`,
  ];

  for (const t of summary.tables) {
    lines.push(
      `  - ${t.tableName}: inserted=${t.inserted}, upserted=${t.upserted}, skipped=${t.skipped}`,
    );
    if (t.samples && t.samples.length > 0) {
      for (const sample of t.samples) {
        lines.push(`      sample: ${JSON.stringify(sample)}`);
      }
    }
  }

  return lines.join('\n');
}

export async function executeRunCommand(options: RunCommandOptions): Promise<number> {
  if (!options.dryRun) {
    const guard = checkProductionTarget({ env: options.env ?? process.env });
    if (guard.isProduction && !options.allowProd) {
      console.error(
        [
          'Refusing to run seed against a detected production target:',
          ...guard.reasons.map((r) => `  - ${r}`),
          'Re-run with --allow-prod only if you intentionally want to seed this database.',
        ].join('\n'),
      );
      return 1;
    }
  }

  const workspace = await loadWorkspace(options.cwd);
  const scenario = workspace.scenarios.get(options.scenario);
  if (!scenario) {
    const available = Array.from(workspace.scenarios.keys()).sort();
    console.error(
      `Scenario "${options.scenario}" not found.${available.length > 0 ? ` Available scenarios: ${available.join(', ')}` : ''}`,
    );
    return 1;
  }

  if (options.dryRun) {
    const result = await workspace.thulir.runScenario(undefined, scenario, {
      dryRun: true,
      seed: options.seed,
      showSamples: options.showSamples,
    });
    console.log(formatSeedSummary(result.summary, `Dry-run scenario "${scenario.name}"`));
    return 0;
  }

  if (!workspace.db) {
    console.error(
      `No Drizzle database instance found in "${workspace.seedEntryPath}" or sibling db/index.ts. Export "db" to run scenarios via the CLI.`,
    );
    return 1;
  }

  const result = await workspace.thulir.runScenario(workspace.db, scenario, {
    mode: options.mode ?? 'reset',
    seed: options.seed,
    showSamples: options.showSamples,
  });

  console.log(formatSeedSummary(result.summary, `Seeded scenario "${scenario.name}"`));
  return 0;
}
