import type { FactoryRegistry } from '../factory/types.ts';
import type { SchemaMeta } from '../schema/types.ts';
import type { SeedValue } from '../seed/hash.ts';
import type { ExpandedPlan, FillRemainingSpec, PlanNode, ValidationIssue } from './types.ts';

export interface PlanGraph {
  readonly rootSeed: SeedValue;
  readonly isScenario: boolean;
  readonly nodes: readonly PlanNode[];
  readonly fillRemaining?: FillRemainingSpec;
}

export function validatePlan(_graph: PlanGraph, _schema: SchemaMeta): readonly ValidationIssue[] {
  throw new Error('Not implemented: validatePlan');
}

export function synthesizeAutoParents(
  _graph: PlanGraph,
  _schema: SchemaMeta,
  _factories: FactoryRegistry,
): PlanGraph {
  throw new Error('Not implemented: synthesizeAutoParents');
}

export function expandPlan(
  _graph: PlanGraph,
  _schema: SchemaMeta,
  _factories: FactoryRegistry,
): ExpandedPlan {
  throw new Error('Not implemented: expandPlan');
}
