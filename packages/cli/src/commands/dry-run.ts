import type { SeedValue } from '@thulir/core';

export interface DryRunCommandOptions {
  readonly scenario: string;
  readonly seed?: SeedValue;
  readonly showSamples?: boolean;
  readonly cwd?: string;
}

export function executeDryRunCommand(_options: DryRunCommandOptions): Promise<number> {
  throw new Error('Not implemented: executeDryRunCommand');
}
