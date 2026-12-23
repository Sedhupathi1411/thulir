import { existsSync, readFileSync } from 'node:fs';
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
import { isEnvLoader, loadEnvFiles, unloadEnvFiles, usesThulirEnv } from './env.ts';
import { CliError } from './errors.ts';

export interface LoadedWorkspace {
  readonly rootDir: string;
  readonly seedEntryPath: string;
  readonly factories: readonly FactoryDefinition[];
  readonly scenarios: ReadonlyMap<string, ScenarioDefinition<DrizzlePlan, unknown, unknown>>;
  readonly thulir: ThulirInstance;
  readonly internals: ThulirInternals;
  readonly db?: unknown;
  /** Database files that exist but threw while loading, when no `db` was found. */
  readonly dbLoadErrors: readonly DbLoadError[];
  /** `.env` files Thulir read. Empty when there are none or the project loads its own. */
  readonly envFiles: readonly string[];
}

export interface DbLoadError {
  readonly file: string;
  readonly error: unknown;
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
  'lib/db/seed.ts',
  'lib/db/seed.mts',
  'lib/db/seed.js',
  'lib/db/seed.mjs',
  'src/lib/db/seed.ts',
  'src/lib/db/seed.js',
  'src/db/seed.ts',
  'src/db/seed.js',
  'db/seed.ts',
  'db/seed.js',
] as const;

const DB_CANDIDATES = [
  './drizzle.ts',
  './index.ts',
  '../db/index.ts',
  '../db/index.mts',
  '../db/index.js',
  '../db/drizzle.ts',
  '../db.ts',
  'src/db/index.ts',
  'src/db/drizzle.ts',
  'src/db.ts',
  'lib/db/drizzle.ts',
  'lib/db/index.ts',
  'src/lib/db/drizzle.ts',
  'src/lib/db/index.ts',
  'db/index.ts',
  'db/drizzle.ts',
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

/** Syntax that Node cannot simply strip. A wrong match is harmless: the compiler handles all of it. */
const NEEDS_COMPILER =
  /\b(?:enum|namespace|module)\s+[\w$]|^\s*@\w|constructor\s*\([^)]*\b(?:public|private|protected|readonly)\s/m;

const NAMED_IMPORTS = /^\s*import\s+(?!type\b)(?:[\w$]+\s*,\s*)?\{([^}]*)\}/gm;

/**
 * Whether the file may import a type without saying so, as in `import { Client, ClientConfig } from
 * 'pg'`. Node keeps such a name and then fails to find it, while a compiler drops it. Types start
 * with a capital letter by convention. A class does too, but compiling its file is harmless.
 */
function mayImportTypeAsValue(source: string): boolean {
  return [...source.matchAll(NAMED_IMPORTS)].some(([, names]) =>
    names?.split(',').some((name) => /^\s*[A-Z]/.test(name)),
  );
}

function projectFilePath(url: string): string | undefined {
  return url.startsWith('file://') && !url.includes('/node_modules/')
    ? fileURLToPath(url)
    : undefined;
}

/** `import x`, `import {`, `import 'x'` or `export` at the start of a line, but not `import(...)`. */
const ESM_SYNTAX = /^\s*(?:import\s*(?:[\w$*{]|['"])|export\s*[\w{*])/m;

/**
 * `npm init` writes `"type": "commonjs"`, so Node would refuse `import` in the project's files. The
 * app's bundler accepts it regardless of that field, and so does Thulir.
 */
function moduleFormatFor(filePath: string, format: string | null | undefined): string | undefined {
  // Files that the resolve hook found itself come without a format
  if (format && !format.startsWith('commonjs')) return undefined;
  if (!/\.(js|ts)$/.test(filePath)) return undefined;
  if (!ESM_SYNTAX.test(readFileSync(filePath, 'utf8'))) return undefined;
  return filePath.endsWith('.ts') ? 'module-typescript' : 'module';
}

interface NodeResolveContext {
  readonly parentURL?: string;
}

type NodeNextResolve = (
  specifier: string,
  context?: NodeResolveContext,
) => { readonly url: string; readonly shortCircuit?: boolean };

interface NodeLoadContext {
  readonly format?: string | null;
}

interface NodeLoadResult {
  readonly format: string;
  readonly source?: string | ArrayBuffer | ArrayBufferView;
  readonly shortCircuit?: boolean;
}

type NodeNextLoad = (url: string, context?: NodeLoadContext) => NodeLoadResult;

interface TsPathMapping {
  readonly baseDir: string;
  readonly paths: Readonly<Record<string, readonly string[]>>;
}

interface TypeScriptCompilerLike {
  readonly ModuleKind: { readonly ESNext: number };
  readonly ScriptTarget: { readonly ES2022: number };
  transpileModule(
    input: string,
    options: {
      readonly compilerOptions?: {
        readonly module?: number;
        readonly target?: number;
        readonly inlineSourceMap?: boolean;
      };
      readonly fileName?: string;
    },
  ): { readonly outputText: string };
}

const tsconfigCache = new Map<string, TsPathMapping | null>();

function stripJsonCommentsAndTrailingCommas(raw: string): string {
  // Strip // and /* */ comments outside string literals
  let out = '';
  let inString = false;
  let escapeNext = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function findTsconfigPaths(startDir: string): TsPathMapping | null {
  const visited: string[] = [];
  let dir = path.resolve(startDir);

  while (true) {
    const cached = tsconfigCache.get(dir);
    if (cached !== undefined) {
      for (const v of visited) tsconfigCache.set(v, cached);
      return cached;
    }
    visited.push(dir);

    const candidate = path.join(dir, 'tsconfig.json');
    if (existsSync(candidate)) {
      let mapping: TsPathMapping | null = null;
      try {
        const raw = readFileSync(candidate, 'utf8');
        const parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(raw)) as {
          compilerOptions?: {
            baseUrl?: string;
            paths?: Record<string, string[]>;
          };
        };
        const pathsObj = parsed.compilerOptions?.paths;
        if (pathsObj && typeof pathsObj === 'object' && Object.keys(pathsObj).length > 0) {
          const baseDir = parsed.compilerOptions?.baseUrl
            ? path.resolve(dir, parsed.compilerOptions.baseUrl)
            : dir;
          mapping = { baseDir, paths: pathsObj };
        }
      } catch {
        mapping = null;
      }
      for (const v of visited) tsconfigCache.set(v, mapping);
      return mapping;
    }

    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  for (const v of visited) tsconfigCache.set(v, null);
  return null;
}

function resolveTsFileCandidate(base: string, specifier: string): string | undefined {
  if (!/\.(ts|mts|cts|js|mjs|cjs|json)$/i.test(specifier)) {
    for (const candidate of [
      `${base}.ts`,
      `${base}.mts`,
      `${base}.tsx`,
      `${base}.js`,
      `${base}.mjs`,
      path.join(base, 'index.ts'),
      path.join(base, 'index.mts'),
      path.join(base, 'index.tsx'),
      path.join(base, 'index.js'),
      path.join(base, 'index.mjs'),
    ]) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  } else if (specifier.endsWith('.js') && !existsSync(base)) {
    const tsCandidate = `${base.slice(0, -3)}.ts`;
    if (existsSync(tsCandidate)) {
      return tsCandidate;
    }
  } else if (existsSync(base)) {
    return base;
  }
  return undefined;
}

function resolveTsconfigPathAlias(specifier: string, parentDir: string): string | undefined {
  const mapping = findTsconfigPaths(parentDir);
  if (!mapping) return undefined;

  for (const [pattern, targets] of Object.entries(mapping.paths)) {
    const starIdx = pattern.indexOf('*');
    if (starIdx === -1) {
      if (specifier !== pattern) continue;
      for (const target of targets) {
        const resolved = resolveTsFileCandidate(path.resolve(mapping.baseDir, target), target);
        if (resolved) return resolved;
      }
    } else {
      const prefix = pattern.slice(0, starIdx);
      const suffix = pattern.slice(starIdx + 1);
      if (
        !specifier.startsWith(prefix) ||
        !specifier.endsWith(suffix) ||
        specifier.length < prefix.length + suffix.length
      ) {
        continue;
      }
      const matched = specifier.slice(prefix.length, specifier.length - suffix.length);
      for (const target of targets) {
        const replaced = target.replace('*', matched);
        const resolved = resolveTsFileCandidate(path.resolve(mapping.baseDir, replaced), replaced);
        if (resolved) return resolved;
      }
    }
  }

  return undefined;
}

interface EsbuildLike {
  transformSync(
    input: string,
    options: {
      readonly loader: 'ts';
      readonly target: string;
      readonly sourcefile: string;
      readonly sourcemap: 'inline';
    },
  ): { readonly code: string };
}

function tryRequire(from: string, ...packages: readonly string[]): unknown {
  try {
    let req = nodeModule.createRequire(from);
    for (const name of packages.slice(0, -1)) req = nodeModule.createRequire(req.resolve(name));
    return req(packages.at(-1) ?? '');
  } catch {
    return undefined;
  }
}

/**
 * Uses the project's own compiler: TypeScript up to version 6, or else esbuild, which `drizzle-kit`
 * and many other tools bring along. TypeScript 7 can no longer compile a single file.
 */
function transpileTypeScript(filePath: string, source: string): string | undefined {
  for (const from of [filePath, import.meta.url]) {
    const ts = tryRequire(from, 'typescript') as TypeScriptCompilerLike | undefined;
    if (typeof ts?.transpileModule === 'function') {
      return ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          inlineSourceMap: true,
        },
        fileName: filePath,
      }).outputText;
    }
    for (const route of [
      ['esbuild'],
      ['drizzle-kit', 'esbuild'],
      ['tsx', 'esbuild'],
      ['vite', 'esbuild'],
    ]) {
      const esbuild = tryRequire(from, ...route) as EsbuildLike | undefined;
      if (typeof esbuild?.transformSync === 'function') {
        return esbuild.transformSync(source, {
          loader: 'ts',
          target: 'es2022',
          sourcefile: filePath,
          sourcemap: 'inline',
        }).code;
      }
    }
  }
  return undefined;
}

/**
 * Registers lightweight Node ESM hooks (Node 22.15+/24+/26+) so projects using:
 * - `"moduleResolution": "Bundler"` (extensionless relative `.ts` imports like `./auth`)
 * - TypeScript `.js`-to-`.ts` imports
 * - `tsconfig.json` `paths` aliases (e.g. `@/*`)
 * - TypeScript syntax unsupported by Node's strip-only mode (e.g. `enum`, `namespace`)
 * - Types imported without the `type` keyword
 * all load cleanly from the CLI.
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
        load?: (url: string, context: NodeLoadContext, nextLoad: NodeNextLoad) => NodeLoadResult;
      }) => void;
    }
  ).registerHooks;

  if (typeof registerHooks !== 'function') return;
  tsResolveHookRegistered = true;

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith('file://')) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        if (isEnvLoader(specifier) && !context.parentURL.includes('/node_modules/')) {
          unloadEnvFiles();
        }

        if (specifier.startsWith('./') || specifier.startsWith('../')) {
          const base = path.resolve(parentDir, specifier);
          const candidate = resolveTsFileCandidate(base, specifier);
          if (candidate) {
            return { url: pathToFileURL(candidate).href, shortCircuit: true };
          }
        } else if (!specifier.startsWith('node:') && !specifier.startsWith('file:')) {
          const aliasCandidate = resolveTsconfigPathAlias(specifier, parentDir);
          if (aliasCandidate) {
            return { url: pathToFileURL(aliasCandidate).href, shortCircuit: true };
          }
        }
      }

      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const filePath = projectFilePath(url);
      const format = filePath ? moduleFormatFor(filePath, context.format) : undefined;
      if (filePath?.endsWith('.ts') && (format ?? context.format) !== 'commonjs-typescript') {
        const source = readFileSync(filePath, 'utf8');
        const transpiled =
          NEEDS_COMPILER.test(source) || mayImportTypeAsValue(source)
            ? transpileTypeScript(filePath, source)
            : undefined;
        if (transpiled !== undefined) {
          // So that errors point at the line in the user's own file
          process.setSourceMapsEnabled(true);
          return { format: 'module', source: transpiled, shortCircuit: true };
        }
      }
      return nextLoad(url, format ? { ...context, format } : context);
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
    throw new CliError(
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
      throw new CliError(`Schema path "${target}" (resolved to "${resolved}") does not exist`);
    }
  }

  if (filesToImport.length === 0) {
    throw new CliError(`No schema module files found for: ${rawTargets.join(', ')}`);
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
  throw new CliError(
    [
      `No Thulir seed file found in "${rootDir}". Create src/seed.ts:`,
      '',
      "  import { createThulir } from 'thulir/drizzle';",
      "  import { db } from './db';",
      "  import * as schema from './db/schema';",
      '',
      '  export const thulir = createThulir({ schema });',
      "  export const dev = thulir.defineScenario('dev', (plan) => {",
      '    plan.addMany(schema.users, 10);',
      '  });',
      '  export { db };',
      '',
      'Other places it looks: src/seed/index.ts, src/db/seed.ts, db/seed.ts, seed.ts. Use --cwd <path> for another project folder.',
    ].join('\n'),
  );
}

async function tryLoadDb(
  rootDir: string,
  seedDir: string,
): Promise<{ readonly db?: unknown; readonly errors: readonly DbLoadError[] }> {
  const errors: DbLoadError[] = [];
  for (const rel of DB_CANDIDATES) {
    const full = rel.startsWith('.') ? path.resolve(seedDir, rel) : path.join(rootDir, rel);
    if (!(await pathExists(full))) continue;
    try {
      const mod = await importModule(full);
      if (isDrizzleLikeDb(mod.db)) return { db: mod.db, errors };
      for (const exported of Object.values(mod)) {
        if (isDrizzleLikeDb(exported)) return { db: exported, errors };
      }
    } catch (error) {
      // Might be an unrelated file, so keep looking and report it only if no db turns up
      errors.push({ file: path.relative(rootDir, full), error });
    }
  }
  return { errors };
}

export function getScenario(
  { scenarios }: LoadedWorkspace,
  name: string,
): ScenarioDefinition<DrizzlePlan, unknown, unknown> {
  const scenario = scenarios.get(name);
  if (scenario) return scenario;
  const available = Array.from(scenarios.keys()).sort();
  throw new CliError(
    `Scenario "${name}" not found. ${available.length > 0 ? `Available scenarios: ${available.join(', ')}` : 'Your seed file exports none.'}`,
  );
}

export async function loadWorkspace(cwd = process.cwd()): Promise<LoadedWorkspace> {
  const rootDir = path.resolve(cwd);
  const seedEntryPath = await findSeedEntry(rootDir);
  const seedDir = path.dirname(seedEntryPath);
  const envFiles = loadEnvFiles(rootDir);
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
    throw new CliError(
      `"${path.relative(rootDir, seedEntryPath)}" does not export your Thulir instance. Add "export" to it: export const thulir = createThulir({ schema })`,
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

  let dbLoadErrors: readonly DbLoadError[] = [];
  if (!db) {
    const loaded = await tryLoadDb(rootDir, seedDir);
    db = loaded.db;
    if (!db) dbLoadErrors = loaded.errors;
  }

  return {
    rootDir,
    seedEntryPath,
    factories: internals.factories.all(),
    scenarios,
    thulir,
    internals,
    db,
    dbLoadErrors,
    envFiles: usesThulirEnv() ? envFiles : [],
  };
}
