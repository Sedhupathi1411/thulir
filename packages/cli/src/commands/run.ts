import { createInterface } from 'node:readline/promises';
import type { SeedMode, SeedSummary, SeedValue } from '@thulir/core';
import { decideReset, describeTarget } from '@thulir/drizzle';
import { formatError, hintForDatabaseError } from '../errors.ts';
import { getScenario, loadWorkspace } from '../loader.ts';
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

function countRows(count: number): string {
  return `${count} ${count === 1 ? 'row' : 'rows'}`;
}

export function formatSeedSummary(
  summary: SeedSummary,
  scenarioName: string,
  dryRun = false,
): string {
  const seed = `"${scenarioName}" (seed: ${String(summary.rootSeed)})`;
  const lines: string[] = [
    dryRun
      ? `Dry run of ${seed}: would write ${countRows(summary.totalRows)}. Nothing was changed.`
      : `Seeded ${seed}: ${countRows(summary.totalRows)} written.`,
  ];

  const nameWidth = Math.max(0, ...summary.tables.map((t) => t.tableName.length));
  for (const t of summary.tables) {
    const parts = [
      t.inserted > 0 ? `${t.inserted} ${dryRun ? 'to add' : 'added'}` : '',
      t.upserted > 0 ? `${t.upserted} ${dryRun ? 'to add or update' : 'added or updated'}` : '',
      t.skipped > 0 ? `${t.skipped} already there` : '',
    ].filter(Boolean);
    lines.push(`  ${t.tableName.padEnd(nameWidth)}  ${parts.join(', ') || 'no rows'}`);
    for (const sample of t.samples ?? []) lines.push(`    sample: ${JSON.stringify(sample)}`);
  }

  const written = new Set(summary.tables.filter((t) => t.inserted > 0).map((t) => t.tableName));
  const autoCreated = (summary.autoCreated ?? []).filter((t) => written.has(t.tableName));
  if (autoCreated.length > 0) {
    lines.push('Added because other rows need them, though your scenario does not mention them:');
    for (const { tableName, rows, usedBy } of autoCreated) {
      const users = usedBy.map(
        (u) => `${u.rows} ${tableName === u.tableName ? 'other ' : ''}${u.tableName}`,
      );
      lines.push(
        `  ${tableName}: ${countRows(rows)}${users.length > 0 ? `, shared by ${users.join(' and ')}` : ''}`,
      );
    }
    lines.push('For more variety, add these tables yourself with plan.addMany().');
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

async function promptForTarget(address: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await rl.question(`Type "${address}" to clear it, or press Enter to cancel: `);
  } finally {
    rl.close();
  }
}

export async function executeRunCommand(options: RunCommandOptions): Promise<number> {
  const workspace = await loadWorkspace(options.cwd);
  const scenario = getScenario(workspace, options.scenario);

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

  if (options.dryRun) {
    const result = await workspace.thulir.runScenario(undefined, scenario, {
      dryRun: true,
      mode: options.mode,
      seed: options.seed,
      showSamples: options.showSamples,
    });
    console.log(formatSeedSummary(result.summary, scenario.name, true));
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
  if (workspace.envFiles.length > 0) {
    console.error(`Environment: ${workspace.envFiles.join(', ')}`);
  }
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
    console.log(formatSeedSummary(result.summary, scenario.name));
    return 0;
  } catch (err) {
    const hint = hintForDatabaseError(err, options.mode);
    console.error(hint ? `${formatError(err)}\n${hint}` : formatError(err));
    return 1;
  }
}
