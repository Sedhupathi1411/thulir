import type { FactoryDefinition, ScenarioDefinition } from '@thulir/core';

export interface LoadedWorkspace {
  readonly rootDir: string;
  readonly seedEntryPath: string;
  readonly factories: readonly FactoryDefinition[];
  readonly scenarios: ReadonlyMap<string, ScenarioDefinition>;
}

export function discoverFactories(_factoriesDir: string): Promise<readonly FactoryDefinition[]> {
  throw new Error('Not implemented: discoverFactories');
}

export function loadWorkspace(_cwd?: string): Promise<LoadedWorkspace> {
  throw new Error('Not implemented: loadWorkspace');
}
