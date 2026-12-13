import type { SeedValue } from '@thulir/core';
import { loadWorkspace } from '../loader.ts';
import { formatSeedSummary } from './run.ts';

export interface DryRunCommandOptions {
  readonly scenario: string;
  readonly seed?: SeedValue;
  readonly showSamples?: boolean;
  readonly cwd?: string;
}

export async function executeDryRunCommand(options: DryRunCommandOptions): Promise<number> {
  const workspace = await loadWorkspace(options.cwd);
  const scenario = workspace.scenarios.get(options.scenario);
  if (!scenario) {
    const available = Array.from(workspace.scenarios.keys()).sort();
    console.error(
      `Scenario "${options.scenario}" not found.${available.length > 0 ? ` Available scenarios: ${available.join(', ')}` : ''}`,
    );
    return 1;
  }

  const result = await workspace.thulir.runScenario(undefined, scenario, {
    dryRun: true,
    seed: options.seed,
    showSamples: options.showSamples,
  });

  console.log(formatSeedSummary(result.summary, `Dry-run scenario "${scenario.name}"`));
  return 0;
}
