export type SeedValue = string | number;

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;
const MASK_32 = 0xffffffffn;

/**
 * Pure-JS, runtime-agnostic 64-bit hash (FNV-1a + SplitMix64 finalizer).
 * Uses zero Node-only APIs so it produces identical results across Node, Bun,
 * Deno, and Cloudflare Workers (`workerd`).
 */
export function hashSegments(segments: readonly (string | number | undefined)[]): bigint {
  let hash = FNV_OFFSET_BASIS_64;

  for (const segment of segments) {
    const str = segment === undefined ? '' : String(segment);
    // Length-prefix each segment to prevent concatenation ambiguity (e.g. "a"+"bc" vs "ab"+"c")
    const encoded = `${str.length}:${str}\0`;
    for (let i = 0; i < encoded.length; i++) {
      hash ^= BigInt(encoded.charCodeAt(i));
      hash = (hash * FNV_PRIME_64) & MASK_64;
    }
  }

  // SplitMix64 finalizer for strong avalanche across similar paths
  let z = (hash + 0x9e3779b97f4a7c15n) & MASK_64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK_64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK_64;
  return (z ^ (z >> 31n)) & MASK_64;
}

export interface CellSeedInput {
  readonly rootSeed: SeedValue;
  readonly rowPath: string;
  readonly table: string;
  readonly column: string;
  readonly tableSalt?: SeedValue;
  readonly columnSalt?: SeedValue;
}

/**
 * Derives an isolated 32-bit unsigned seed for a single cell.
 * Adding sibling tables, columns, or named groups never alters this value.
 */
export function deriveCellSeed(input: CellSeedInput): number {
  const h = hashSegments([
    'cell',
    input.rootSeed,
    input.tableSalt,
    input.columnSalt,
    input.rowPath,
    input.table,
    input.column,
  ]);
  return Number(h & MASK_32);
}

export interface CountSeedInput {
  readonly rootSeed: SeedValue;
  readonly parentPath: string;
  readonly childTable: string;
  readonly group?: string;
}

/**
 * Derives an isolated 32-bit unsigned seed for per-parent variable cardinality
 * (e.g. `{ min: 5, max: 50 }` users per org).
 */
export function deriveCountSeed(input: CountSeedInput): number {
  const h = hashSegments([
    'count',
    input.rootSeed,
    input.group,
    input.parentPath,
    input.childTable,
  ]);
  return Number(h & MASK_32);
}
