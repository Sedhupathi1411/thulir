import type { SeedValue } from '@thulir/core';
import { executeRunCommand } from './run.ts';

export interface DryRunCommandOptions {
  readonly scenario: string;
  readonly seed?: SeedValue;
  readonly showSamples?: boolean;
  readonly cwd?: string;
}

export async function executeDryRunCommand(options: DryRunCommandOptions): Promise<number> {
  return executeRunCommand({ ...options, dryRun: true });
}
