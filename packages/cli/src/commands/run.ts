import type { SeedMode, SeedValue } from '@thulir/core';

export interface RunCommandOptions {
  readonly scenario: string;
  readonly mode?: SeedMode;
  readonly seed?: SeedValue;
  readonly allowProd?: boolean;
  readonly showSamples?: boolean;
  readonly cwd?: string;
}

export function executeRunCommand(_options: RunCommandOptions): Promise<number> {
  throw new Error('Not implemented: executeRunCommand');
}
