import path from 'node:path';
import { parseArgs } from 'node:util';
import type { SeedMode, SeedValue } from '@thulir/core';
import { type DryRunCommandOptions, executeDryRunCommand } from './commands/dry-run.ts';
import { executeInspectCommand, type InspectCommandOptions } from './commands/inspect.ts';
import { executeListCommand, type ListCommandOptions } from './commands/list.ts';
import { executeRunCommand, type RunCommandOptions } from './commands/run.ts';
import { executeValidateCommand, type ValidateCommandOptions } from './commands/validate.ts';
import { findEnvFiles } from './env.ts';
import { describeFailure } from './errors.ts';

export {
  discoverFactories,
  ensureTsResolveHook,
  hasSeedEntry,
  type LoadedWorkspace,
  loadSchemaDirectly,
  loadWorkspace,
} from './loader.ts';
export {
  checkProductionTarget,
  type ProdGuardInput,
  type ProdGuardResult,
} from './prod-guard.ts';
export {
  type DryRunCommandOptions,
  executeDryRunCommand,
  executeInspectCommand,
  executeListCommand,
  executeRunCommand,
  executeValidateCommand,
  type InspectCommandOptions,
  type ListCommandOptions,
  type RunCommandOptions,
  type ValidateCommandOptions,
};

export const CLI_VERSION = '0.1.0-beta.0';

const SEED_MODES: readonly SeedMode[] = ['reset', 'skipExisting', 'append'];

const FLAGS = {
  mode: { type: 'string' },
  target: { type: 'string' },
  seed: { type: 'string' },
  'dry-run': { type: 'boolean' },
  'show-samples': { type: 'boolean' },
  'allow-prod': { type: 'boolean' },
  json: { type: 'boolean' },
  'low-only': { type: 'boolean' },
  schema: { type: 'string' },
  cwd: { type: 'string' },
} as const;

type FlagName = keyof typeof FLAGS;

const COMMANDS: Readonly<
  Record<string, { readonly maxTargets: 0 | 1; readonly flags: readonly FlagName[] }>
> = {
  run: {
    maxTargets: 1,
    flags: ['mode', 'target', 'seed', 'dry-run', 'show-samples', 'allow-prod', 'cwd'],
  },
  'dry-run': { maxTargets: 1, flags: ['seed', 'show-samples', 'cwd'] },
  list: { maxTargets: 0, flags: ['cwd'] },
  validate: { maxTargets: 1, flags: ['cwd'] },
  inspect: { maxTargets: 0, flags: ['json', 'low-only', 'schema', 'cwd'] },
};

export interface ParsedCliArgs {
  readonly command: string;
  readonly scenario?: string;
  readonly mode?: SeedMode;
  readonly target?: string;
  readonly seed?: SeedValue;
  readonly dryRun: boolean;
  readonly allowProd: boolean;
  readonly showSamples: boolean;
  readonly json: boolean;
  readonly lowOnly: boolean;
  readonly schema?: string;
  readonly cwd?: string;
}

/**
 * Strict on purpose: a mistyped flag must never fall back to a default that writes data.
 * Throws with a readable message on anything it does not recognise.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: FLAGS,
    allowPositionals: true,
    strict: true,
  });
  const [command, scenario, ...extra] = positionals;
  const spec = command && Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!command || !spec) {
    throw new Error(command ? `Unknown command: ${command}` : 'Missing command');
  }

  const unexpected = spec.maxTargets === 0 ? positionals.slice(1) : extra;
  if (unexpected.length > 0) {
    throw new Error(`Unexpected argument for "${command}": ${unexpected.join(' ')}`);
  }
  for (const [flag, value] of Object.entries(values)) {
    if (!spec.flags.includes(flag as FlagName)) {
      throw new Error(`--${flag} does not apply to "${command}"`);
    }
    if (value === '') throw new Error(`--${flag} needs a value`);
  }

  const mode = SEED_MODES.find((m) => m === values.mode);
  if (values.mode !== undefined && !mode) {
    throw new Error(`Invalid --mode "${values.mode}". Use one of: ${SEED_MODES.join(', ')}`);
  }

  return {
    command,
    scenario,
    mode,
    target: values.target,
    seed: values.seed,
    dryRun: values['dry-run'] ?? false,
    allowProd: values['allow-prod'] ?? false,
    showSamples: values['show-samples'] ?? false,
    json: values.json ?? false,
    lowOnly: values['low-only'] ?? false,
    schema: values.schema,
    cwd: values.cwd,
  };
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    console.log(
      [
        'thulir (துளிர்) — Deterministic, git-safe database seeding',
        '',
        'Usage:',
        '  thulir <command> [options]',
        '',
        'Commands:',
        '  run <scenario>       Execute a seed scenario (add --dry-run to preview without DB writes)',
        '  list                 List the scenarios you can run',
        '  validate [scenario]  Validate factories and scenarios against your ORM schema',
        '  inspect              See which columns get realistic data vs. generic placeholders',
        '',
        'Options:',
        '  --mode <mode>        Required to write: reset | skipExisting | append',
        '  --target <address>   Database that reset may clear (required for remote databases)',
        '  --seed <value>       Override scenario root seed',
        '  --dry-run            Preview planned rows without writing to the database',
        '  --show-samples       Print sample generated rows',
        '  --allow-prod         Write even if the target looks like production',
        '  --low-only           Show only low-confidence columns (inspect)',
        '  --json               Output machine-readable JSON (inspect)',
        '  --schema <path>      Drizzle schema file or directory (inspect, auto-reads drizzle.config.*)',
        '  --cwd <path>         Working directory',
      ].join('\n'),
    );
    return 0;
  }

  if (argv[0] === '--version' || argv[0] === '-v') {
    console.log(`thulir ${CLI_VERSION}`);
    return 0;
  }

  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    console.error(
      `${err instanceof Error ? err.message : String(err)}\nRun "thulir --help" for usage.`,
    );
    return 1;
  }
  try {
    return await runCommand(parsed);
  } catch (err) {
    const cwd = path.resolve(parsed.cwd ?? process.cwd());
    console.error(describeFailure(err, { cwd, envFiles: findEnvFiles(cwd) }));
    return 1;
  }
}

async function runCommand(parsed: ParsedCliArgs): Promise<number> {
  const { command, scenario } = parsed;

  if (command === 'run') {
    if (!scenario) {
      console.error(
        'Missing scenario name. Usage: thulir run <scenario>\nRun "thulir list" to see yours.',
      );
      return 1;
    }
    return executeRunCommand({
      scenario,
      mode: parsed.mode,
      target: parsed.target,
      seed: parsed.seed,
      dryRun: parsed.dryRun,
      allowProd: parsed.allowProd,
      showSamples: parsed.showSamples,
      cwd: parsed.cwd,
    });
  }

  if (command === 'dry-run') {
    if (!scenario) {
      console.error('Missing scenario name. Usage: thulir dry-run <scenario>');
      return 1;
    }
    return executeDryRunCommand({
      scenario,
      seed: parsed.seed,
      showSamples: parsed.showSamples,
      cwd: parsed.cwd,
    });
  }

  if (command === 'list') return executeListCommand({ cwd: parsed.cwd });

  if (command === 'validate') {
    return executeValidateCommand({ scenario, cwd: parsed.cwd });
  }

  return executeInspectCommand({
    cwd: parsed.cwd,
    schema: parsed.schema,
    json: parsed.json,
    lowOnly: parsed.lowOnly,
  });
}

export { unsupportedNodeMessage } from './node-version.ts';
