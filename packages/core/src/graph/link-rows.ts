import type {
  ColumnMeta,
  CompositeForeignKeyMeta,
  SchemaMeta,
  TableMeta,
} from '../schema/types.ts';
import { pickStable, type StableKey, stableScore } from '../seed/stable-pick.ts';
import type { ExpandedRowEdge, ExpandedRowSpec } from './types.ts';

/** A foreign key that Thulir fills in itself, once every row of the plan is known. */
export interface PendingLink {
  readonly column: ColumnMeta;
  readonly targetTable: string;
  readonly seed: number;
  /** Prefer a parent that no other row uses in this column. */
  readonly distinct: boolean;
  /** Leave the column null when no parent agrees with the row's other links. */
  readonly optional?: boolean;
}

export interface LinkRowsInput {
  readonly schema: SchemaMeta;
  /** Parents before children, as far as the schema allows. */
  readonly tableOrder: readonly string[];
  readonly rowsByTable: ReadonlyMap<string, readonly ExpandedRowSpec[]>;
  readonly rowsById: ReadonlyMap<string, ExpandedRowSpec>;
  /** By row id. The chosen edges are added to the row. */
  readonly pending: Map<string, readonly PendingLink[]>;
  readonly edgesOf: (rowId: string) => ExpandedRowEdge[];
  /** `table.column` to the parents its rows already use. */
  readonly usedParents: Map<string, Set<string>>;
  readonly stableKeyOf: (rowId: string) => StableKey;
  /** Adds a parent row, with the given links and its other required ones open. */
  readonly createParent: (
    tableName: string,
    edges: readonly ExpandedRowEdge[],
    rowPath: string,
  ) => string;
}

/**
 * What a row belongs to, directly or through its parents: `projects` -> one project,
 * `organizations` -> one organization. `null` when its links disagree, so it has no single owner.
 */
type Owners = ReadonlyMap<string, string | null>;

interface CandidateIndex {
  readonly byOwner: ReadonlyMap<string, readonly string[]>;
  readonly withoutOwner: readonly string[];
}

const MAX_STEPS = 300;

const PEOPLE_TABLE = /(^|[._])(users?|people|persons?|profiles?)$/i;
const OWNERSHIP_COLUMN = /^(user|owner)(_?id)?$/i;
/** Things people do to each other's records. Their `userId` is the visitor, not the owner. */
const INTERACTION_TABLE =
  /(comment|repl(y|ies)|review|rating|reaction|like|vote|follow|favou?rite|booking|reservation|enrol|registration|attend|participant|member|view|report|feedback|bid|purchase)/i;

function findColumn(table: TableMeta, name: string): ColumnMeta | undefined {
  return table.columns.find((c) => c.name === name || c.propertyName === name);
}

export function findCompositeForeignKey(
  table: TableMeta,
  column: ColumnMeta,
  targetTable: string,
): CompositeForeignKeyMeta | undefined {
  return table.compositeForeignKeys?.find(
    (cfk) =>
      cfk.targetTable === targetTable &&
      (cfk.columns.includes(column.name) || cfk.columns.includes(column.propertyName)),
  );
}

function getUniqueKeys(table: TableMeta): readonly (readonly string[])[] {
  const keys = [...(table.compositeUniqueKeys ?? []), ...(table.expressionUniqueKeys ?? [])];
  if (table.compositePrimaryKey) keys.push(table.compositePrimaryKey);
  return keys;
}

/** `(userId, postId)` as a unique key means "this person did something with that post". */
function isInteractionTable(table: TableMeta): boolean {
  if (INTERACTION_TABLE.test(table.baseName ?? table.name)) return true;
  return getUniqueKeys(table).some((key) => {
    const targets = key.map((name) => findColumn(table, name)?.foreignKey?.targetTable);
    return (
      targets.some((t) => t !== undefined && PEOPLE_TABLE.test(t)) &&
      targets.some((t) => t !== undefined && !PEOPLE_TABLE.test(t))
    );
  });
}

/**
 * Chooses a parent for every link the user left open. Children spread over all rows of the parent
 * table, and the links of one row agree with each other: a task's assignee comes from the task's
 * own organization, and a vote's chat is the chat of its message.
 */
export function linkRows(input: LinkRowsInput): void {
  const { schema, tableOrder, rowsByTable, rowsById, pending, edgesOf, stableKeyOf } = input;
  const tableRank = new Map(tableOrder.map((name, i) => [name, i]));
  const ownersByRow = new Map<string, Owners>();
  const resolvingOwners = new Set<string>();
  const interactionTables = new Map<TableMeta, boolean>();
  const candidateIndexes = new Map<string, CandidateIndex>();

  const isInteraction = (table: TableMeta): boolean => {
    let known = interactionTables.get(table);
    if (known === undefined) {
      known = isInteractionTable(table);
      interactionTables.set(table, known);
    }
    return known;
  };

  /** Different people may own a record and what it belongs to, unless both say `userId`. */
  const personKey = (table: TableMeta, people: string, column: string): string | undefined =>
    OWNERSHIP_COLUMN.test(column) && !isInteraction(table)
      ? `${people}#${column.toLowerCase()}`
      : undefined;

  /** How a link to `targetTable` counts as ownership, or undefined when it does not. */
  const ownerKey = (table: TableMeta, edge: ExpandedRowEdge): string | undefined => {
    if (edge.targetTable === table.name) return undefined;
    if (!PEOPLE_TABLE.test(edge.targetTable)) return edge.targetTable;
    return personKey(table, edge.targetTable, edge.fkColumn);
  };

  const computeOwners = (table: TableMeta, edges: readonly ExpandedRowEdge[]): Owners => {
    const direct = new Map<string, string | null>();
    for (const edge of edges) {
      const key = ownerKey(table, edge);
      if (!key) continue;
      const known = direct.get(key);
      direct.set(key, known === undefined || known === edge.targetRowId ? edge.targetRowId : null);
    }
    const inherited = new Map<string, string | null>();
    for (const parentId of new Set(edges.map((e) => e.targetRowId))) {
      for (const [key, owner] of ownersOf(parentId)) {
        if (direct.has(key) || key === table.name) continue;
        if (key.includes('#') && isInteraction(table)) continue;
        const known = inherited.get(key);
        inherited.set(key, known === undefined || known === owner ? owner : null);
      }
    }
    for (const [key, owner] of direct) inherited.set(key, owner);
    return inherited;
  };

  const ownersOf = (rowId: string): Owners => {
    const known = ownersByRow.get(rowId);
    if (known) return known;
    const table = schema.tables.get(rowsById.get(rowId)?.tableName ?? '');
    if (!table || resolvingOwners.has(rowId)) return new Map();
    resolvingOwners.add(rowId);
    const owners = computeOwners(table, edgesOf(rowId));
    resolvingOwners.delete(rowId);
    // A row in a reference cycle may still get links of its own
    if (resolvingOwners.size === 0 && !pending.has(rowId)) ownersByRow.set(rowId, owners);
    return owners;
  };

  const agrees = (owners: Owners, candidateId: string): boolean => {
    for (const [key, owner] of ownersOf(candidateId)) {
      const mine = owners.get(key);
      if (owner !== null && mine !== null && mine !== undefined && mine !== owner) return false;
    }
    return true;
  };

  /** Every row of `targetTable`, grouped by what it belongs to under `key`. */
  const indexCandidates = (targetTable: string, key: string): CandidateIndex => {
    const cacheKey = `${targetTable}\n${key}`;
    let index = candidateIndexes.get(cacheKey);
    if (!index) {
      const byOwner = new Map<string, string[]>();
      const withoutOwner: string[] = [];
      for (const { rowId } of rowsByTable.get(targetTable) ?? []) {
        const owner = ownersOf(rowId).get(key);
        if (owner === null || owner === undefined) {
          withoutOwner.push(rowId);
          continue;
        }
        const list = byOwner.get(owner);
        if (list) list.push(rowId);
        else byOwner.set(owner, [rowId]);
      }
      index = { byOwner, withoutOwner };
      candidateIndexes.set(cacheKey, index);
    }
    return index;
  };

  const allRowIds = new Map<string, readonly string[]>();
  const rowIdsOf = (tableName: string): readonly string[] => {
    let ids = allRowIds.get(tableName);
    if (!ids) {
      ids = (rowsByTable.get(tableName) ?? []).map((r) => r.rowId);
      allRowIds.set(tableName, ids);
    }
    return ids;
  };

  const poolKeys = new WeakMap<readonly string[], { lo: Int32Array; hi: Int32Array }>();
  /** `pickStable(pool, 1)` for lists that are searched once per row, so it has to be quick. */
  const pickBest = (
    pool: readonly string[],
    seed: number,
    isExcluded: (id: string) => boolean,
  ): string | undefined => {
    let keys = poolKeys.get(pool);
    if (!keys) {
      keys = { lo: new Int32Array(pool.length), hi: new Int32Array(pool.length) };
      for (let i = 0; i < pool.length; i++) {
        const key = stableKeyOf(pool[i] as string);
        keys.lo[i] = key.lo;
        keys.hi[i] = key.hi;
      }
      poolKeys.set(pool, keys);
    }
    let best: string | undefined;
    let bestScore = -1;
    for (let i = 0; i < pool.length; i++) {
      const score = stableScore(seed, keys.lo[i] as number, keys.hi[i] as number);
      if (score > bestScore && !isExcluded(pool[i] as string)) {
        best = pool[i];
        bestScore = score;
      }
    }
    return best;
  };

  const findAgreeing = (table: TableMeta, link: PendingLink, owners: Owners): readonly string[] => {
    const { targetTable } = link;
    const linksToTarget = table.columns.filter((c) => c.foreignKey?.targetTable === targetTable);
    const isPerson = PEOPLE_TABLE.test(targetTable);
    const key = isPerson ? personKey(table, targetTable, link.column.propertyName) : targetTable;
    const owner = (linksToTarget.length > 1 && !isPerson) || !key ? undefined : owners.get(key);
    if (owner) return agrees(owners, owner) ? [owner] : [];

    const all = rowIdsOf(targetTable);
    let smallest: readonly string[] | undefined;
    for (const [key, mine] of owners) {
      if (mine === null) continue;
      const { byOwner, withoutOwner } = indexCandidates(targetTable, key);
      if (byOwner.size === 0) continue;
      const owned = byOwner.get(mine) ?? [];
      const matching = withoutOwner.length === 0 ? owned : [...owned, ...withoutOwner];
      if (!smallest || matching.length < smallest.length) smallest = matching;
    }
    if (!smallest) return all;
    return smallest.every((id) => agrees(owners, id))
      ? smallest
      : smallest.filter((id) => agrees(owners, id));
  };

  const makeEdges = (
    row: ExpandedRowSpec,
    table: TableMeta,
    link: PendingLink,
    targetRowId: string,
    current: readonly ExpandedRowEdge[],
  ): readonly ExpandedRowEdge[] => {
    const { column, targetTable } = link;
    const composite = findCompositeForeignKey(table, column, targetTable);
    if (!composite) {
      const targetColumn = column.foreignKey?.targetColumn;
      return [
        ...current,
        {
          fkColumn: column.propertyName,
          targetTable,
          ...(targetColumn ? { targetColumn } : {}),
          targetRowId,
        },
      ];
    }
    // All columns of a composite key come from the same parent row
    const edges = [...current];
    composite.columns.forEach((name, i) => {
      const targetColumn = composite.targetColumns[i];
      const companion = findColumn(table, name);
      if (!companion || !targetColumn) return;
      if (companion.propertyName in row.overrides || companion.name in row.overrides) return;
      const edge = { fkColumn: companion.propertyName, targetTable, targetColumn, targetRowId };
      const at = edges.findIndex((e) => e.fkColumn === companion.propertyName);
      if (at < 0) {
        edges.push(edge);
        return;
      }
      const target = schema.tables.get(targetTable);
      const targetProp = target && findColumn(target, targetColumn)?.propertyName;
      const sameValue = edgesOf(targetRowId).some(
        (e) => e.fkColumn === targetProp && e.targetRowId === edges[at]?.targetRowId,
      );
      if (!sameValue) edges[at] = edge;
    });
    return edges;
  };

  /** The parents a unique key combines, or undefined when other columns can tell rows apart. */
  const describeKeys = (
    row: ExpandedRowSpec,
    table: TableMeta,
    edges: readonly ExpandedRowEdge[],
  ): readonly string[] => {
    const claims: string[] = [];
    for (const key of getUniqueKeys(table)) {
      const parts: string[] = [];
      for (const name of key) {
        const column = findColumn(table, name);
        const edge = edges.find((e) => e.fkColumn === column?.propertyName);
        if (edge) {
          parts.push(edge.targetRowId);
        } else if (column && column.propertyName in row.overrides) {
          const value = row.overrides[column.propertyName];
          if (typeof value === 'function' || typeof value === 'object') break;
          parts.push(`=${String(value)}`);
        } else if (column?.dataType.kind === 'enum' || column?.dataType.kind === 'boolean') {
          parts.push('*');
        } else {
          break;
        }
      }
      if (parts.length === key.length && edges.length > 0) {
        claims.push(`${key.join(',')}:${parts.join('|')}`);
      }
    }
    return claims;
  };

  const chooseParents = (
    row: ExpandedRowSpec,
    table: TableMeta,
    links: readonly PendingLink[],
    claimed: ReadonlySet<string>,
    rules: { readonly agree: boolean; readonly unique: boolean },
  ): readonly ExpandedRowEdge[] | undefined => {
    let steps = 0;
    const search = (
      index: number,
      edges: readonly ExpandedRowEdge[],
    ): readonly ExpandedRowEdge[] | undefined => {
      const link = links[index];
      if (!link) {
        const isTaken = rules.unique && describeKeys(row, table, edges).some((k) => claimed.has(k));
        return isTaken ? undefined : edges;
      }
      const pool = rules.agree
        ? findAgreeing(table, link, computeOwners(table, edges))
        : rowIdsOf(link.targetTable);
      const used =
        link.distinct && rules.unique
          ? input.usedParents.get(`${table.name}.${link.column.propertyName}`)
          : undefined;
      // Two links to the same table mean two different rows, such as blocker and blocked
      const siblings =
        rules.unique && !findCompositeForeignKey(table, link.column, link.targetTable)
          ? edges.filter((e) => e.targetTable === link.targetTable).map((e) => e.targetRowId)
          : [];
      const isExcluded = (id: string): boolean => siblings.includes(id) || used?.has(id) === true;

      const first = pickBest(pool, link.seed, isExcluded);
      if (!first) return undefined;
      const found = search(index + 1, makeEdges(row, table, link, first, edges));
      if (found) return found;
      for (const id of pickStable(pool, MAX_STEPS, link.seed, stableKeyOf)) {
        if (id === first || isExcluded(id)) continue;
        if (++steps > MAX_STEPS) return undefined;
        const next = search(index + 1, makeEdges(row, table, link, id, edges));
        if (next) return next;
      }
      return undefined;
    };
    return search(0, edgesOf(row.rowId));
  };

  /** The row and column a foreign key value originally comes from. */
  const traceValue = (edge: ExpandedRowEdge): ExpandedRowEdge => {
    let origin = edge;
    for (let depth = 0; depth < 10; depth++) {
      const target = schema.tables.get(origin.targetTable);
      const prop = target && origin.targetColumn && findColumn(target, origin.targetColumn);
      const next = prop
        ? edgesOf(origin.targetRowId).find((e) => e.fkColumn === prop.propertyName)
        : undefined;
      if (!next) return origin;
      origin = next;
    }
    return origin;
  };

  /**
   * Composite foreign keys that share a column, such as `(productId, storeId)` and
   * `(collectionId, storeId)`, only accept parents from the same store. When the plan has no such
   * pair left, this adds the missing parent.
   */
  const createMatchingParent = (
    row: ExpandedRowSpec,
    table: TableMeta,
    links: readonly PendingLink[],
    claimed: ReadonlySet<string>,
  ): readonly ExpandedRowEdge[] | undefined => {
    for (const link of links) {
      const composite = findCompositeForeignKey(table, link.column, link.targetTable);
      const target = schema.tables.get(link.targetTable);
      if (!composite || !target) continue;
      const others = links.filter((l) => l !== link);
      const edges = chooseParents(row, table, others, claimed, { agree: true, unique: true });
      if (!edges) continue;

      const parentEdges: ExpandedRowEdge[] = [];
      composite.columns.forEach((name, i) => {
        const shared = edges.find((e) => e.fkColumn === findColumn(table, name)?.propertyName);
        const targetColumn = findColumn(target, composite.targetColumns[i] ?? '');
        if (!shared || !targetColumn) return;
        parentEdges.push({ ...traceValue(shared), fkColumn: targetColumn.propertyName });
      });
      if (parentEdges.length === 0) continue;

      const rowPath = `${row.rowPath}/${link.column.name}:${link.targetTable}`;
      const parentId = input.createParent(link.targetTable, parentEdges, rowPath);
      const parent = rowsById.get(parentId);
      if (!parent) continue;
      allRowIds.delete(link.targetTable);
      for (const key of candidateIndexes.keys()) {
        if (key.startsWith(`${link.targetTable}\n`)) candidateIndexes.delete(key);
      }
      const open = pending.get(parentId);
      if (open) linkRow(parent, target, open, claimedKeys(target));
      return makeEdges(row, table, link, parentId, edges);
    }
    return undefined;
  };

  const claimedByTable = new Map<TableMeta, Set<string>>();
  const claimedKeys = (table: TableMeta): Set<string> => {
    let claimed = claimedByTable.get(table);
    if (!claimed) {
      claimed = new Set();
      for (const { rowId } of rowsByTable.get(table.name) ?? []) {
        const row = rowsById.get(rowId);
        if (!row || pending.has(rowId)) continue;
        for (const key of describeKeys(row, table, edgesOf(rowId))) claimed.add(key);
      }
      claimedByTable.set(table, claimed);
    }
    return claimed;
  };

  for (const tableName of tableOrder) {
    const table = schema.tables.get(tableName);
    const rows = rowsByTable.get(tableName) ?? [];
    if (!table || !rows.some((r) => pending.has(r.rowId))) continue;

    const claimed = claimedKeys(table);
    for (const row of [...rows]) {
      const open = pending.get(row.rowId);
      if (open) linkRow(row, table, open, claimed);
    }
  }

  function linkRow(
    row: ExpandedRowSpec,
    table: TableMeta,
    open: readonly PendingLink[],
    claimed: Set<string>,
  ): void {
    // The most specific parent first: a message decides the chat, a chat does not decide the message
    const ranked = [...open].sort(
      (a, b) => (tableRank.get(b.targetTable) ?? 0) - (tableRank.get(a.targetTable) ?? 0),
    );
    const links = ranked.filter((l) => !l.optional);
    let edges =
      chooseParents(row, table, links, claimed, { agree: true, unique: true }) ??
      createMatchingParent(row, table, links, claimed) ??
      chooseParents(row, table, links, claimed, { agree: false, unique: true }) ??
      chooseParents(row, table, links, claimed, { agree: false, unique: false });
    if (!edges) {
      const missing = links.find((l) => rowIdsOf(l.targetTable).length === 0);
      throw new Error(
        `"${table.name}.${missing?.column.propertyName}" needs a row in "${missing?.targetTable}", but the plan creates none`,
      );
    }
    const target = edgesOf(row.rowId);
    for (const link of ranked) {
      if (!link.optional) continue;
      target.splice(0, target.length, ...edges);
      edges = chooseParents(row, table, [link], claimed, { agree: true, unique: true }) ?? edges;
    }
    target.splice(0, target.length, ...edges);
    pending.delete(row.rowId);
    for (const key of describeKeys(row, table, edges)) claimed.add(key);
    for (const { column } of ranked) {
      const parent = edges.find((e) => e.fkColumn === column.propertyName);
      if (!parent) continue;
      const usedKey = `${table.name}.${column.propertyName}`;
      const used = input.usedParents.get(usedKey) ?? new Set<string>();
      used.add(parent.targetRowId);
      input.usedParents.set(usedKey, used);
    }
  }
}
