export type { Faker } from '@faker-js/faker';
export {
  CellCycleError,
  type DeferredDerivedCell,
  type ResolvedGraphResult,
  type ResolveGraphInput,
  resolveGraphValues,
  type TableRefResolver,
} from './datagen/graph-resolver.ts';
export {
  type BuiltinInferenceSource,
  type InferContext,
  type InferenceConfidence,
  type InferenceSource,
  type InferredColumnRule,
  inferColumnValue,
  resolveBuiltinRule,
} from './datagen/infer.ts';
export {
  type ColumnInspectEntry,
  type InspectReport,
  type InspectSchemaOptions,
  inspectSchema,
  type TableInspectEntry,
} from './datagen/inspect.ts';
export {
  createUniqueTracker,
  generateUniqueValue,
  type UniqueTracker,
} from './datagen/unique.ts';
export type {
  FindExistingOptions,
  InsertBatchOptions,
  OrmAdapter,
  UpdateBatchOptions,
  UpdateRowPatch,
  UpsertBatchOptions,
} from './executor/adapter.ts';
export {
  type ExecutePlanOptions,
  executePlan,
  type PushOptions,
  type SeedResult,
  type SeedSummary,
  type TableSeedSummary,
} from './executor/runner.ts';
export {
  type AnyDataset,
  type ArrayDatasetOptions,
  type BaseDatasetOptions,
  type Dataset,
  type DatasetConstraints,
  type DatasetFieldPattern,
  type DatasetFields,
  type DatasetLoader,
  type DatasetMatch,
  type DatasetOptions,
  type DatasetPicker,
  defineDataset,
  matchDataset,
  type PickerDatasetOptions,
} from './factory/dataset.ts';
export {
  type ColumnMatcher,
  type MatcherGeneratorContext,
  type MatcherGeneratorFn,
  type MatcherPattern,
  type MatcherPredicate,
  matchColumn,
} from './factory/matcher.ts';
export {
  type ChildrenAccessor,
  type ColumnGeneratorContext,
  type ColumnGeneratorFn,
  type ColumnRule,
  type ColumnRulesMap,
  createFactoryRegistry,
  type FactoryDefinition,
  type FactoryRegistry,
  type RelatedAccessor,
  type SaltedColumnRule,
} from './factory/types.ts';
export {
  expandPlan,
  type PlanGraph,
  type SynthesizeAutoParentsOptions,
  synthesizeAutoParents,
  validatePlan,
} from './graph/plan.ts';
export {
  type BasePlanNode,
  type ConnectPlanNode,
  type ExpandedPlan,
  type ExpandedRowEdge,
  type ExpandedRowSpec,
  type ExpandedTableBatch,
  type FieldValueOrRef,
  type FillRemainingSpec,
  type ForEachPlanNode,
  type NodeKind,
  type NodeOverrides,
  PICK_FROM_SYMBOL,
  type PickFromRef,
  type PlanNode,
  ROW_REF_SYMBOL,
  ROWS_REF_SYMBOL,
  type RowPlanNode,
  type RowRef,
  type RowSource,
  type RowsRef,
  type ScenarioDefinition,
  type ScenarioWithOptions,
  type SeedMode,
  type UpsertManyPlanNode,
  type ValidationIssue,
  type ValidationIssueCode,
} from './graph/types.ts';
export {
  type DeferredFkEdge,
  SchemaCycleError,
  type SelfReferenceEdge,
  type TopoSortOptions,
  type TopoSortResult,
  topologicalSort,
} from './schema/topo.ts';
export type {
  ColumnDataType,
  ColumnMeta,
  CompositeForeignKeyMeta,
  ForeignKeyMeta,
  SchemaMeta,
  TableMeta,
} from './schema/types.ts';
export {
  type CellSeedInput,
  type ConnectSeedInput,
  type CountSeedInput,
  type DatasetSeedInput,
  deriveCellSeed,
  deriveConnectSeed,
  deriveCountSeed,
  deriveDatasetSeed,
  hashSegments,
  type SeedValue,
} from './seed/hash.ts';
export {
  type CountRange,
  type CountSpec,
  createCellFaker,
  createPrng,
  DEFAULT_REFERENCE_DATE,
  type Prng,
  pickDeterministic,
  type ReferenceDateInput,
  resolveCount,
  resolveReferenceDate,
  sampleDistinctDeterministic,
} from './seed/prng.ts';
