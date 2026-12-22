import { createInterface } from 'node:readline/promises';
import type { SeedMode, SeedSummary, SeedValue } from '@thulir/core';
import { decideReset, describeTarget } from '@thulir/drizzle';
import { loadWorkspace } from '../loader.ts';
import { checkProductionTarget } from '../prod-guard.ts';

export interface RunCommandOptions {
  readonly scenario: string;
  readonly mode?: SeedMode;
  readonly seed?: SeedValue;
  readonly dryRun?: boolean;
  readonly allowProd?: boolean;
  /** The database `reset` is meant to clear. */
  readonly target?: string;
  /** Asks for the target interactively. Defaults to a terminal prompt when stdin is a TTY. */
  readonly confirmTarget?: (address: string) => Promise<string>;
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

  const repeated = summary.tables.filter((t) => t.duplicatesOnRerun).map((t) => t.tableName);
  if (repeated.length > 0) {
    lines.push(
      `Running this again adds the same rows again to: ${repeated.join(', ')}. ` +
        'Give these tables a unique column, or set matchBy in their factory, so Thulir can recognise its rows.',
    );
  }

  return lines.join('\n');
}

function formatError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
  return cause ? `${message}\nCause: ${cause}` : message;
}

async function promptForTarget(address: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await rl.question(`Type "${address}" to clear it, or press Enter to cancel: `);
  } finally {
    rl.close();
  }
}

export async function executeRunCommand(options: RunCommandOptions): Promise<number> {
  if (!options.dryRun && !options.mode) {
    console.error(
      [
        'Missing --mode. Choose how to treat existing data:',
        '  --mode reset         Clear every table in the schema, then seed',
        '  --mode skipExisting  Keep existing rows and add missing ones',
        '  --mode append        Insert without clearing or checking existing rows',
        'Add --dry-run to preview without writing.',
      ].join('\n'),
    );
    return 1;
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

  if (!workspace.db && workspace.dbLoadErrors.length > 0) {
    for (const { file, error } of workspace.dbLoadErrors) {
      console.error(`Could not load your database from "${file}": ${formatError(error)}`);
    }
    return 1;
  }
  if (!workspace.db) {
    console.error(
      `No Drizzle database instance found in "${workspace.seedEntryPath}" or sibling db/index.ts. Export "db" to run scenarios via the CLI.`,
    );
    return 1;
  }

  // Everything below runs after the app has loaded, so values from its .env files are visible
  const target = describeTarget(workspace.db);
  const guard = checkProductionTarget({ target, env: options.env ?? process.env });
  if (guard.isProduction && !options.allowProd) {
    console.error(
      [
        'Refusing to seed what looks like production:',
        ...guard.reasons.map((r) => `  - ${r}`),
        'Pass --allow-prod only if you intend to write to this database.',
      ].join('\n'),
    );
    return 1;
  }

  let named = options.target;
  if (options.mode === 'reset') {
    const { schema, targets } = workspace.internals;
    let decision = decideReset(target, named, targets);
    const tables = Array.from(schema.tables.keys());
    console.error(
      `Reset clears all ${tables.length} tables in your schema on "${decision.address}" (${target.kind}): ${tables.join(', ')}`,
    );

    const confirmTarget =
      options.confirmTarget ?? (process.stdin.isTTY ? promptForTarget : undefined);
    if (!decision.allowed && decision.reason === 'unnamed' && confirmTarget) {
      const answer = (await confirmTarget(decision.address)).trim().toLowerCase();
      if (answer !== decision.address) {
        console.error('Cancelled. Nothing was changed.');
        return 1;
      }
      named = answer;
      decision = decideReset(target, named, targets);
    }
    if (!decision.allowed) {
      console.error(
        decision.reason === 'unnamed'
          ? `${decision.message}\nFrom the CLI: --target ${target.kind === 'opaque' ? '<name>' : decision.address}`
          : decision.message,
      );
      return 1;
    }
  } else {
    console.error(`Seeding "${target.address}" (${target.kind}) with --mode ${options.mode}`);
  }

  try {
    const result = await workspace.thulir.runScenario(workspace.db, scenario, {
      mode: options.mode,
      seed: options.seed,
      showSamples: options.showSamples,
      ...(named ? { target: named } : {}),
    });
    console.log(formatSeedSummary(result.summary, `Seeded scenario "${scenario.name}"`));
    return 0;
  } catch (err) {
    console.error(formatError(err));
    return 1;
  }
}
