import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

/** Packages that load `.env` files. A project that imports one decides for itself which files count. */
const ENV_LOADERS =
  /^(dotenv|dotenv-flow|dotenv-expand|dotenv-safe|@dotenvx\/dotenvx|@next\/env)(\/|$)/;

const setByThulir = new Map<string, string>();
let watchesLoadEnvFile = false;

export function isEnvLoader(specifier: string): boolean {
  return ENV_LOADERS.test(specifier);
}

/** Takes back what `loadEnvFiles` set, because most loaders skip variables that already exist. */
export function unloadEnvFiles(): void {
  for (const [key, value] of setByThulir) {
    if (process.env[key] === value) delete process.env[key];
  }
  setByThulir.clear();
}

/** Existing `.env` files, most important first, in the order Next.js and Vite use. */
export function findEnvFiles(rootDir: string): readonly string[] {
  const nodeEnv = process.env.NODE_ENV ?? '';
  const stage = /^[\w-]+$/.test(nodeEnv) ? nodeEnv : 'development';
  return [`.env.${stage}.local`, '.env.local', `.env.${stage}`, '.env'].filter((file) =>
    existsSync(path.join(rootDir, file)),
  );
}

/**
 * Loads the project's `.env` files for apps whose framework normally does it. Variables that are already set win.
 * @returns The names of the files it read.
 */
export function loadEnvFiles(rootDir: string): readonly string[] {
  unloadEnvFiles();
  if (!watchesLoadEnvFile) {
    watchesLoadEnvFile = true;
    const original = process.loadEnvFile;
    process.loadEnvFile = (file) => {
      unloadEnvFiles();
      original.call(process, file);
    };
  }

  const files = findEnvFiles(rootDir);
  for (const file of files) {
    const variables = parseEnv(readFileSync(path.join(rootDir, file), 'utf8'));
    for (const [key, value] of Object.entries(variables)) {
      if (value === undefined || key in process.env) continue;
      process.env[key] = value;
      setByThulir.set(key, value);
    }
  }
  return files;
}

/** Whether the project left the loading to Thulir. */
export function usesThulirEnv(): boolean {
  return setByThulir.size > 0;
}
