import type { SeedMode, SeedValue } from '@thulir/core';
import { type DryRunCommandOptions, executeDryRunCommand } from './commands/dry-run.ts';
import { executeInspectCommand, type InspectCommandOptions } from './commands/inspect.ts';
import { executeRunCommand, type RunCommandOptions } from './commands/run.ts';
import { executeValidateCommand, type ValidateCommandOptions } from './commands/validate.ts';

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
  executeRunCommand,
  executeValidateCommand,
  type InspectCommandOptions,
  type RunCommandOptions,
  type ValidateCommandOptions,
};

export const CLI_VERSION = '0.0.1';

export interface ParsedCliArgs {
  readonly command?: string;
  readonly target?: string;
  readonly mode?: SeedMode;
  readonly seed?: SeedValue;
  readonly dryRun: boolean;
  readonly allowProd: boolean;
  readonly showSamples: boolean;
  readonly json: boolean;
  readonly lowOnly: boolean;
  readonly schema?: string;
  readonly cwd?: string;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let command: string | undefined;
  let target: string | undefined;
  let mode: SeedMode | undefined;
  let seed: SeedValue | undefined;
  let dryRun = false;
  let allowProd = false;
  let showSamples = false;
  let json = false;
  let lowOnly = false;
  let schema: string | undefined;
  let cwd: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;

    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--allow-prod') {
      allowProd = true;
    } else if (arg === '--show-samples') {
      showSamples = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--low-only') {
      lowOnly = true;
    } else if (arg === '--mode' && argv[i + 1]) {
      const value = argv[++i];
      if (value === 'reset' || value === 'skipExisting' || value === 'append') {
        mode = value;
      }
    } else if (arg === '--seed' && argv[i + 1]) {
      seed = argv[++i];
    } else if (arg === '--schema' && argv[i + 1]) {
      schema = argv[++i];
    } else if (arg === '--cwd' && argv[i + 1]) {
      cwd = argv[++i];
    } else if (!arg.startsWith('-')) {
      if (!command) {
        command = arg;
      } else if (!target) {
        target = arg;
      }
    } else if (!command) {
      command = arg;
    }
  }

  return {
    command,
    target,
    mode,
    seed,
    dryRun,
    allowProd,
    showSamples,
    json,
    lowOnly,
    schema,
    cwd,
  };
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseCliArgs(argv);
  const { command, target } = parsed;

  if (!command || command === '--help' || command === '-h') {
    console.log(
      [
        'thulir (துளிர்) — Deterministic, git-safe database seeding',
        '',
        'Usage:',
        '  thulir <command> [options]',
        '',
        'Commands:',
        '  run <scenario>       Execute a seed scenario (add --dry-run to preview without DB writes)',
        '  validate [scenario]  Validate factories and scenarios against your ORM schema',
        '  inspect              See which columns get realistic data vs. generic placeholders',
        '',
        'Options:',
        '  --mode <mode>        Execution mode: reset | skipExisting | append',
        '  --seed <value>       Override scenario root seed',
        '  --dry-run            Preview planned rows without writing to the database',
        '  --show-samples       Print sample generated rows',
        '  --allow-prod         Bypass production target safety guard',
        '  --low-only           Show only low-confidence columns (inspect)',
        '  --json               Output machine-readable JSON (inspect)',
        '  --schema <path>      Drizzle schema file or directory (inspect, auto-reads drizzle.config.*)',
        '  --cwd <path>         Working directory',
      ].join('\n'),
    );
    return 0;
  }

  if (command === '--version' || command === '-v') {
    console.log(`thulir ${CLI_VERSION}`);
    return 0;
  }

  if (command === 'run') {
    if (!target) {
      console.error('Missing scenario name. Usage: thulir run <scenario>');
      return 1;
    }
    return executeRunCommand({
      scenario: target,
      mode: parsed.mode,
      seed: parsed.seed,
      dryRun: parsed.dryRun,
      allowProd: parsed.allowProd,
      showSamples: parsed.showSamples,
      cwd: parsed.cwd,
    });
  }

  if (command === 'dry-run') {
    if (!target) {
      console.error('Missing scenario name. Usage: thulir dry-run <scenario>');
      return 1;
    }
    return executeDryRunCommand({
      scenario: target,
      seed: parsed.seed,
      showSamples: parsed.showSamples,
      cwd: parsed.cwd,
    });
  }

  if (command === 'validate') {
    return executeValidateCommand({ scenario: target, cwd: parsed.cwd });
  }

  if (command === 'inspect') {
    return executeInspectCommand({
      cwd: parsed.cwd,
      schema: parsed.schema,
      json: parsed.json,
      lowOnly: parsed.lowOnly,
    });
  }

  console.error(`Unknown command: ${command}. Run "thulir --help" for usage.`);
  return 1;
}
