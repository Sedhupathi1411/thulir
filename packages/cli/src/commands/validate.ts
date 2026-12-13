import {
  CellCycleError,
  createUniqueTracker,
  expandPlan,
  type PlanGraph,
  resolveGraphValues,
  synthesizeAutoParents,
  validatePlan,
} from '@thulir/core';
import { loadWorkspace } from '../loader.ts';

export interface ValidateCommandOptions {
  readonly scenario?: string;
  readonly cwd?: string;
}

export async function executeValidateCommand(options: ValidateCommandOptions): Promise<number> {
  const workspace = await loadWorkspace(options.cwd);
  const { internals } = workspace;

  let errorCount = 0;
  let warningCount = 0;

  // 1. Validate requested scenario (or all discovered scenarios)
  const targetScenarios = options.scenario
    ? (() => {
        const found = workspace.scenarios.get(options.scenario);
        if (!found) {
          const available = Array.from(workspace.scenarios.keys()).sort();
          console.error(
            `Scenario "${options.scenario}" not found.${available.length > 0 ? ` Available scenarios: ${available.join(', ')}` : ''}`,
          );
          errorCount++;
          return [];
        }
        return [found];
      })()
    : Array.from(workspace.scenarios.values());

  for (const scenario of targetScenarios) {
    const graph = internals.buildScenarioGraph(scenario);
    const issues = validatePlan(graph, internals.schema);
    for (const issue of issues) {
      if (issue.severity === 'error') {
        errorCount++;
        console.error(`[${scenario.name}] ERROR [${issue.code}]: ${issue.message}`);
      } else {
        warningCount++;
        console.warn(`[${scenario.name}] WARN  [${issue.code}]: ${issue.message}`);
      }
    }
  }

  // 2. Pre-DB 1-row-per-table in-memory resolution pass to detect CellCycleError and broken rules
  const syntheticGraph: PlanGraph = {
    rootSeed: internals.defaultSeed,
    isScenario: false,
    nodes: [],
    fillRemaining: { count: 1 },
  };
  try {
    const normalized = synthesizeAutoParents(
      syntheticGraph,
      internals.schema,
      internals.factories,
      {
        matchers: internals.matchers,
        datasets: internals.datasets,
      },
    );
    const expanded = expandPlan(normalized, internals.schema, internals.factories);
    await resolveGraphValues({
      schema: internals.schema,
      plan: expanded,
      rootSeed: internals.defaultSeed,
      referenceDate: internals.referenceDate,
      factories: internals.factories,
      matchers: internals.matchers,
      datasets: internals.datasets,
      uniqueTracker: createUniqueTracker(),
      tableRefResolver: internals.tableRefResolver,
    });
  } catch (err) {
    errorCount++;
    if (err instanceof CellCycleError) {
      console.error(`ERROR [CELL_CYCLE]: ${err.message}`);
    } else {
      console.error(`ERROR [DATAGEN]: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (errorCount > 0) {
    console.error(`Validation failed with ${errorCount} error(s) and ${warningCount} warning(s).`);
    return 1;
  }

  console.log(
    `Validation passed (${targetScenarios.length} scenario(s), ${internals.schema.tables.size} table(s), ${warningCount} warning(s)).`,
  );
  return 0;
}
