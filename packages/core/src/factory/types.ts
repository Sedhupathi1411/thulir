import type { Faker } from '@faker-js/faker';
import type { SeedValue } from '../seed/hash.ts';

export type RelatedAccessor = <TRelated = Record<string, unknown>>(
  tableRef: unknown,
  viaColumn?: unknown,
) => TRelated;

export type ChildrenAccessor = <TChild = Record<string, unknown>>(
  tableRef: unknown,
  viaColumn?: unknown,
) => readonly TChild[];

export interface ColumnGeneratorContext<
  TRow extends Record<string, unknown>,
  TExcludeKey extends keyof TRow = never,
> {
  readonly faker: Faker;
  readonly now: Date;
  readonly row: Readonly<Omit<TRow, TExcludeKey>>;
  readonly related: RelatedAccessor;
  readonly children: ChildrenAccessor;
  readonly index: number;
  readonly rowPath: string;
}

export type ColumnGeneratorFn<
  TRow extends Record<string, unknown>,
  TValue,
  TExcludeKey extends keyof TRow = never,
> = (ctx: ColumnGeneratorContext<TRow, TExcludeKey>) => TValue | Promise<TValue>;

export interface SaltedColumnRule<
  TRow extends Record<string, unknown>,
  TValue,
  TExcludeKey extends keyof TRow = never,
> {
  readonly seed: SeedValue;
  readonly generate: ColumnGeneratorFn<TRow, TValue, TExcludeKey>;
}

export type ColumnRule<
  TRow extends Record<string, unknown>,
  TValue,
  TExcludeKey extends keyof TRow = never,
> =
  | TValue
  | ColumnGeneratorFn<TRow, TValue, TExcludeKey>
  | SaltedColumnRule<TRow, TValue, TExcludeKey>;

export type ColumnRulesMap<TRow extends Record<string, unknown>> = {
  readonly [K in keyof TRow]?: ColumnRule<TRow, TRow[K], K>;
};

export interface FactoryDefinition<
  TRow extends Record<string, unknown> = Record<string, unknown>,
  TTraits extends Record<string, ColumnRulesMap<TRow>> = Record<string, ColumnRulesMap<TRow>>,
> {
  readonly tableName: string;
  readonly seed?: SeedValue;
  readonly matchBy?: readonly string[];
  readonly columns: ColumnRulesMap<TRow>;
  readonly traits: TTraits;
  readonly activeTraits: readonly (keyof TTraits & string)[];
}

export interface FactoryRegistry {
  register(factory: FactoryDefinition): void;
  get(tableName: string): FactoryDefinition | undefined;
  all(): readonly FactoryDefinition[];
}

export function createFactoryRegistry(initial?: readonly FactoryDefinition[]): FactoryRegistry {
  const byTable = new Map<string, FactoryDefinition>();

  if (initial) {
    for (const factory of initial) {
      byTable.set(factory.tableName, factory);
    }
  }

  return {
    register(factory: FactoryDefinition): void {
      byTable.set(factory.tableName, factory);
    },
    get(tableName: string): FactoryDefinition | undefined {
      return byTable.get(tableName);
    },
    all(): readonly FactoryDefinition[] {
      return Array.from(byTable.values());
    },
  };
}
