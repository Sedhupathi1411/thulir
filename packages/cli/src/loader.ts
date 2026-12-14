import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import * as nodeModule from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { FactoryDefinition, ScenarioDefinition } from '@thulir/core';
import {
  createThulir,
  type DrizzlePlan,
  THULIR_INTERNALS,
  type ThulirInstance,
  type ThulirInternals,
} from '@thulir/drizzle';

export interface LoadedWorkspace {
  readonly rootDir: string;
  readonly seedEntryPath: string;
  readonly factories: readonly FactoryDefinition[];
  readonly scenarios: ReadonlyMap<string, ScenarioDefinition<DrizzlePlan, unknown, unknown>>;
  readonly thulir: ThulirInstance;
  readonly internals: ThulirInternals;
  readonly db?: unknown;
}

const ENTRY_CANDIDATES = [
  'src/seed/index.ts',
  'src/seed/index.mts',
  'src/seed/index.js',
  'src/seed/index.mjs',
  'src/seed.ts',
  'src/seed.mts',
  'src/seed.js',
  'src/seed.mjs',
  'seed/index.ts',
  'seed/index.js',
  'seed.ts',
  'seed.js',
  'drizzle/seed.ts',
  'drizzle/seed.js',
] as const;

const DB_CANDIDATES = [
  '../db/index.ts',
  '../db/index.mts',
  '../db/index.js',
  '../db.ts',
  'src/db/index.ts',
  'src/db.ts',
] as const;

const DRIZZLE_CONFIG_CANDIDATES = [
  'drizzle.config.ts',
  'drizzle.config.mts',
  'drizzle.config.js',
  'drizzle.config.mjs',
] as const;

const MODULE_EXT_PATTERN = /\.(ts|mts|js|mjs)$/i;
const IGNORED_FILE_PATTERN = /(\.(test|spec|d)\.(ts|mts|js|mjs)$|^_)/i;

let tsResolveHookRegistered = false;

interface NodeResolveContext {
  readonly parentURL?: string;
}

type NodeNextResolve = (
  specifier: string,
  context?: NodeResolveContext,
) => { readonly url: string; readonly shortCircuit?: boolean };

/**
 * Registers a lightweight Node ESM resolve hook (Node 22.15+/24+/26+) so projects using
 * `"moduleResolution": "Bundler"` (extensionless relative `.ts` imports like `./auth`)
 * or TypeScript `.js`-to-`.ts` imports load cleanly from the CLI.
 */
export function ensureTsResolveHook(): void {
  if (tsResolveHookRegistered) return;
  const registerHooks = (
    nodeModule as {
      registerHooks?: (hooks: {
        resolve: (
          specifier: string,
          context: NodeResolveContext,
          nextResolve: NodeNextResolve,
        ) => { readonly url: string; readonly shortCircuit?: boolean };
      }) => void;
    }
  ).registerHooks;

  if (typeof registerHooks !== 'function') return;
  tsResolveHookRegistered = true;

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        context.parentURL?.startsWith('file://')
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const base = path.resolve(parentDir, specifier);

        if (!/\.(ts|mts|cts|js|mjs|cjs|json)$/i.test(specifier)) {
          for (const candidate of [
            `${base}.ts`,
            `${base}.mts`,
            `${base}.js`,
            `${base}.mjs`,
            path.join(base, 'index.ts'),
            path.join(base, 'index.mts'),
            path.join(base, 'index.js'),
            path.join(base, 'index.mjs'),
          ]) {
            if (existsSync(candidate)) {
              return { url: pathToFileURL(candidate).href, shortCircuit: true };
            }
          }
        } else if (specifier.endsWith('.js') && !existsSync(base)) {
          const tsCandidate = `${base.slice(0, -3)}.ts`;
          if (existsSync(tsCandidate)) {
            return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
          }
        }
      }

      return nextResolve(specifier, context);
    },
  });
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(dirPath: string): Promise<boolean> {
  try {
    const s = await stat(dirPath);
    return s.isDirectory();
  } catch {
    return false;
  }
}

async function collectModuleFiles(dirPath: string): Promise<string[]> {
  if (!(await isDirectory(dirPath))) return [];
  const entries = await readdir(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectModuleFiles(full)));
    } else if (
      entry.isFile() &&
      MODULE_EXT_PATTERN.test(entry.name) &&
      !IGNORED_FILE_PATTERN.test(entry.name)
    ) {
      files.push(full);
    }
  }
  return files;
}

function isFactoryDefinition(value: unknown): value is FactoryDefinition {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.tableName === 'string' &&
    typeof candidate.columns === 'object' &&
    candidate.columns !== null &&
    typeof candidate.traits === 'object' &&
    candidate.traits !== null
  );
}

function extractFactoryDefinition(value: unknown): FactoryDefinition | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  if ('definition' in candidate && isFactoryDefinition(candidate.definition)) {
    return candidate.definition;
  }
  if (isFactoryDefinition(value)) {
    return value;
  }
  return undefined;
}

function isScenarioDefinition(
  value: unknown,
): value is ScenarioDefinition<DrizzlePlan, unknown, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.name === 'string' &&
    typeof candidate.build === 'function' &&
    typeof candidate.with === 'function'
  );
}

function isThulirInstance(value: unknown): value is ThulirInstance {
  return typeof value === 'object' && value !== null && THULIR_INTERNALS in value;
}

function isDrizzleLikeDb(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.insert === 'function' &&
    typeof candidate.select === 'function' &&
    typeof candidate.delete === 'function'
  );
}

async function importModule(filePath: string): Promise<Record<string, unknown>> {
  ensureTsResolveHook();
  const url = pathToFileURL(filePath).href;
  return (await import(url)) as Record<string, unknown>;
}

function parseSchemaPathsFromDrizzleConfigText(source: string): readonly string[] {
  const arrayMatch = /\bschema\s*:\s*\[([^\]]+)\]/s.exec(source);
  if (arrayMatch?.[1]) {
    const items: string[] = [];
    for (const m of arrayMatch[1].matchAll(/['"]([^'"]+)['"]/g)) {
      if (m[1]) items.push(m[1]);
    }
    if (items.length > 0) return items;
  }

  const singleMatch = /\bschema\s*:\s*['"]([^'"]+)['"]/.exec(source);
  if (singleMatch?.[1]) {
    return [singleMatch[1]];
  }
  return [];
}

async function resolveDrizzleConfigSchemas(rootDir: string): Promise<readonly string[]> {
  for (const rel of DRIZZLE_CONFIG_CANDIDATES) {
    const full = path.join(rootDir, rel);
    if (!(await pathExists(full))) continue;

    try {
      const mod = await importModule(full);
      const cfg = (mod.default ?? mod) as { schema?: unknown };
      if (typeof cfg.schema === 'string') {
        return [cfg.schema];
      }
      if (Array.isArray(cfg.schema)) {
        const list = cfg.schema.filter((v): v is string => typeof v === 'string');
        if (list.length > 0) return list;
      }
    } catch {
      // Fallback to lightweight static parsing if drizzle-kit isn't resolvable
    }

    try {
      const raw = await readFile(full, 'utf8');
      const parsed = parseSchemaPathsFromDrizzleConfigText(raw);
      if (parsed.length > 0) return parsed;
    } catch {
      // Ignore unreadable file
    }
  }
  return [];
}

export async function loadSchemaDirectly(
  cwd = process.cwd(),
  schemaPathOverride?: string,
): Promise<{ readonly thulir: ThulirInstance; readonly schemaPaths: readonly string[] }> {
  const rootDir = path.resolve(cwd);
  const rawTargets = schemaPathOverride
    ? [schemaPathOverride]
    : await resolveDrizzleConfigSchemas(rootDir);

  if (rawTargets.length === 0) {
    throw new Error(
      `Could not locate a Drizzle schema under "${rootDir}". Pass --schema <path>, add drizzle.config.ts, or create a seed entry file (e.g. src/seed.ts).`,
    );
  }

  const filesToImport: string[] = [];
  for (const target of rawTargets) {
    // Strip trailing glob patterns like `src/db/schema/*` or `src/db/schema/*.ts`
    const cleaned = target.replace(/\/\*+(?:\.[a-z0-9]+)?$/i, '');
    const resolved = path.resolve(rootDir, cleaned);
    if (await isDirectory(resolved)) {
      filesToImport.push(...(await collectModuleFiles(resolved)));
    } else if (await pathExists(resolved)) {
      filesToImport.push(resolved);
    } else {
      throw new Error(`Schema path "${target}" (resolved to "${resolved}") does not exist`);
    }
  }

  if (filesToImport.length === 0) {
    throw new Error(`No schema module files found for: ${rawTargets.join(', ')}`);
  }

  const mergedSchema: Record<string, unknown> = {};
  let exportIndex = 0;
  for (const file of filesToImport) {
    const mod = await importModule(file);
    for (const [key, value] of Object.entries(mod)) {
      if (value === null || typeof value !== 'object') continue;
      const exportKey = key in mergedSchema ? `${key}_${exportIndex++}` : key;
      mergedSchema[exportKey] = value;
    }
  }

  const thulir = createThulir({ schema: mergedSchema });
  return { thulir, schemaPaths: filesToImport };
}

async function isThulirSeedEntryFile(filePath: string): Promise<boolean> {
  try {
    const content = await readFile(filePath, 'utf8');
    return /\bcreateThulir\b|['"]@?thulir(?:\/|['"])/.test(content);
  } catch {
    return false;
  }
}

export async function hasSeedEntry(cwd = process.cwd()): Promise<boolean> {
  const rootDir = path.resolve(cwd);
  for (const rel of ENTRY_CANDIDATES) {
    const full = path.join(rootDir, rel);
    if ((await pathExists(full)) && (await isThulirSeedEntryFile(full))) {
      return true;
    }
  }
  return false;
}

export async function discoverFactories(
  factoriesDir: string,
): Promise<readonly FactoryDefinition[]> {
  const files = await collectModuleFiles(factoriesDir);
  const discovered: FactoryDefinition[] = [];
  const seenTables = new Set<string>();

  for (const file of files) {
    const mod = await importModule(file);
    for (const exported of Object.values(mod)) {
      const def = extractFactoryDefinition(exported);
      if (def && !seenTables.has(def.tableName)) {
        seenTables.add(def.tableName);
        discovered.push(def);
      }
    }
  }

  return discovered;
}

function collectScenariosFromModule(
  mod: Record<string, unknown>,
  scenarios: Map<string, ScenarioDefinition<DrizzlePlan, unknown, unknown>>,
): void {
  // Check default export first, then named exports (named preset `.with(..., { name })` wins cleanly)
  for (const [exportKey, exported] of Object.entries(mod)) {
    if (!isScenarioDefinition(exported)) continue;
    if (exportKey === 'default' && scenarios.has(exported.name)) continue;
    scenarios.set(exported.name, exported);
  }
}

async function findSeedEntry(rootDir: string): Promise<string> {
  for (const rel of ENTRY_CANDIDATES) {
    const full = path.join(rootDir, rel);
    if ((await pathExists(full)) && (await isThulirSeedEntryFile(full))) {
      return full;
    }
  }
  throw new Error(
    `Could not find a Thulir seed entry file under "${rootDir}". Expected one of: ${ENTRY_CANDIDATES.slice(0, 5).join(', ')}`,
  );
}

async function tryLoadDb(rootDir: string, seedDir: string): Promise<unknown> {
  for (const rel of DB_CANDIDATES) {
    const full = rel.startsWith('..') ? path.resolve(seedDir, rel) : path.join(rootDir, rel);
    if (!(await pathExists(full))) continue;
    try {
      const mod = await importModule(full);
      if (isDrizzleLikeDb(mod.db)) return mod.db;
      for (const exported of Object.values(mod)) {
        if (isDrizzleLikeDb(exported)) return exported;
      }
    } catch {
      // Ignore unrelated candidate files that cannot be imported cleanly
    }
  }
  return undefined;
}

export async function loadWorkspace(cwd = process.cwd()): Promise<LoadedWorkspace> {
  const rootDir = path.resolve(cwd);
  const seedEntryPath = await findSeedEntry(rootDir);
  const seedDir = path.dirname(seedEntryPath);
  const entryMod = await importModule(seedEntryPath);

  let thulir: ThulirInstance | undefined;
  let db: unknown;

  for (const exported of Object.values(entryMod)) {
    if (!thulir && isThulirInstance(exported)) {
      thulir = exported;
    }
    if (!db && isDrizzleLikeDb(exported)) {
      db = exported;
    }
  }

  if (!thulir) {
    throw new Error(
      `Seed entry "${seedEntryPath}" does not export a Thulir instance created with createThulir()`,
    );
  }

  const internals = thulir[THULIR_INTERNALS];
  if (!internals) {
    throw new Error(`Thulir instance in "${seedEntryPath}" is missing internal metadata`);
  }

  // Auto-discover and register factories when `factories: './factories'` was configured
  if (internals.factoriesDir) {
    const resolvedFactoriesDir = path.resolve(seedDir, internals.factoriesDir);
    const discovered = await discoverFactories(resolvedFactoriesDir);
    for (const def of discovered) {
      internals.factories.register(def);
    }
  }

  const scenarios = new Map<string, ScenarioDefinition<DrizzlePlan, unknown, unknown>>();
  collectScenariosFromModule(entryMod, scenarios);

  const scenariosDir = path.join(seedDir, 'scenarios');
  const scenarioFiles = await collectModuleFiles(scenariosDir);
  for (const file of scenarioFiles) {
    const mod = await importModule(file);
    collectScenariosFromModule(mod, scenarios);
  }

  if (!db) {
    db = await tryLoadDb(rootDir, seedDir);
  }

  return {
    rootDir,
    seedEntryPath,
    factories: internals.factories.all(),
    scenarios,
    thulir,
    internals,
    db,
  };
}
