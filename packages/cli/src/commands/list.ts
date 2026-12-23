import { loadWorkspace } from '../loader.ts';

export interface ListCommandOptions {
  readonly cwd?: string;
}

export async function executeListCommand(options: ListCommandOptions): Promise<number> {
  const { scenarios, seedEntryPath } = await loadWorkspace(options.cwd);
  const names = Array.from(scenarios.keys()).sort();
  console.log(
    names.length > 0
      ? names.join('\n')
      : `No scenarios found. Export one from "${seedEntryPath}": export const dev = thulir.defineScenario('dev', (plan) => { … })`,
  );
  return 0;
}
