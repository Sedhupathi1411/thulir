import type { ColumnRulesMap, FactoryDefinition, Faker, SeedValue } from '@thulir/core';
import type { AnyColumn, InferInsertModel, InferSelectModel, Table } from 'drizzle-orm';
import { getDrizzleTableName } from './extract/index.ts';

export type DrizzleTableColumn<TTable extends Table> =
  TTable['_']['columns'][keyof TTable['_']['columns']];

export type DrizzleRelatedAccessor = <TRelatedTable extends Table>(
  table: TRelatedTable,
  viaColumn?: AnyColumn,
) => InferSelectModel<TRelatedTable>;

export type DrizzleChildrenAccessor = <TChildTable extends Table>(
  table: TChildTable,
  viaColumn?: AnyColumn,
) => readonly InferSelectModel<TChildTable>[];

export interface DrizzleColumnContext<
  TTable extends Table,
  TExcludeKey extends keyof InferSelectModel<TTable> = never,
> {
  readonly faker: Faker;
  readonly now: Date;
  readonly row: Readonly<Omit<InferSelectModel<TTable>, TExcludeKey>>;
  readonly related: DrizzleRelatedAccessor;
  readonly children: DrizzleChildrenAccessor;
  readonly index: number;
  readonly rowPath: string;
}

export type DrizzleColumnGeneratorFn<
  TTable extends Table,
  TValue,
  TExcludeKey extends keyof InferSelectModel<TTable> = never,
> = (ctx: DrizzleColumnContext<TTable, TExcludeKey>) => TValue | Promise<TValue>;

export interface DrizzleSaltedColumnRule<
  TTable extends Table,
  TValue,
  TExcludeKey extends keyof InferSelectModel<TTable> = never,
> {
  readonly seed: SeedValue;
  readonly generate: DrizzleColumnGeneratorFn<TTable, TValue, TExcludeKey>;
}

export type DrizzleColumnRule<
  TTable extends Table,
  TValue,
  TExcludeKey extends keyof InferSelectModel<TTable> = never,
> =
  | TValue
  | DrizzleColumnGeneratorFn<TTable, TValue, TExcludeKey>
  | DrizzleSaltedColumnRule<TTable, TValue, TExcludeKey>;

export type DrizzleColumnRules<TTable extends Table> = {
  readonly [K in keyof InferInsertModel<TTable>]?: DrizzleColumnRule<
    TTable,
    InferInsertModel<TTable>[K],
    K & keyof InferSelectModel<TTable>
  >;
};

export type DrizzleMatchBy<TTable extends Table = Table> =
  | DrizzleTableColumn<TTable>
  | readonly DrizzleTableColumn<TTable>[];

export interface DrizzleFactoryOptions<TTable extends Table, TTraitName extends string = never> {
  readonly matchBy?: DrizzleMatchBy<TTable>;
  readonly seed?: SeedValue;
  readonly columns?: DrizzleColumnRules<TTable>;
  readonly traits?: Readonly<Record<TTraitName, DrizzleColumnRules<TTable>>>;
}

export interface DrizzleFactoryLike<TTable extends Table = Table> {
  readonly table: TTable;
  readonly definition: FactoryDefinition<InferSelectModel<TTable>>;
}

export interface DrizzleFactory<TTable extends Table, TTraitName extends string = never>
  extends DrizzleFactoryLike<TTable> {
  readonly traits: {
    readonly [K in TTraitName]: DrizzleFactory<TTable, TTraitName>;
  };
}

function buildFactoryVariant<TTable extends Table, TTraitName extends string>(
  table: TTable,
  baseDefinition: FactoryDefinition<InferSelectModel<TTable>>,
  activeTraits: readonly TTraitName[],
): DrizzleFactory<TTable, TTraitName> {
  const definition: FactoryDefinition<InferSelectModel<TTable>> = {
    ...baseDefinition,
    activeTraits,
  };

  const traitsObj = {} as Record<TTraitName, DrizzleFactory<TTable, TTraitName>>;
  for (const traitName of Object.keys(baseDefinition.traits) as TTraitName[]) {
    Object.defineProperty(traitsObj, traitName, {
      enumerable: true,
      get() {
        const nextActive = activeTraits.includes(traitName)
          ? activeTraits
          : [...activeTraits, traitName];
        return buildFactoryVariant(table, baseDefinition, nextActive);
      },
    });
  }

  return {
    table,
    definition,
    traits: traitsObj,
  };
}

export function defineFactory<TTable extends Table, TTraitName extends string = never>(
  table: TTable,
  options: DrizzleFactoryOptions<TTable, TTraitName>,
): DrizzleFactory<TTable, TTraitName> {
  const tableName = getDrizzleTableName(table);
  const matchBy = options.matchBy
    ? Array.isArray(options.matchBy)
      ? (options.matchBy as readonly AnyColumn[]).map((c) => c.name)
      : [(options.matchBy as AnyColumn).name]
    : undefined;

  const baseDefinition: FactoryDefinition<InferSelectModel<TTable>> = {
    tableName,
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(matchBy ? { matchBy } : {}),
    columns: (options.columns ?? {}) as ColumnRulesMap<InferSelectModel<TTable>>,
    traits: (options.traits ?? {}) as Record<string, ColumnRulesMap<InferSelectModel<TTable>>>,
    activeTraits: [],
  };

  return buildFactoryVariant<TTable, TTraitName>(table, baseDefinition, []);
}
