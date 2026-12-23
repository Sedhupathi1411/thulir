import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** A mistake the user can fix from the message alone, so it is shown without a stack trace. */
export class CliError extends Error {}

const MAX_QUERY_LENGTH = 200;

function causeChain(err: unknown): readonly Error[] {
  const chain: Error[] = [];
  for (let e = err; e instanceof Error && !chain.includes(e); e = e.cause) chain.push(e);
  return chain;
}

/** Drizzle puts the whole statement and every parameter in its message, which can fill the screen. */
function shortenQuery(message: string): string {
  return message.replace(/Failed query: ([\s\S]*)/, (_, query: string) => {
    const sql = (query.split('\nparams:')[0] ?? '').trim();
    return `Failed query: ${sql.length > MAX_QUERY_LENGTH ? `${sql.slice(0, MAX_QUERY_LENGTH)}…` : sql}`;
  });
}

export function formatError(err: unknown): string {
  const [first, ...causes] = causeChain(err);
  if (!first) return String(err);
  const cause = causes.at(-1);
  const lines = [shortenQuery(first.message)];
  if (cause && !first.message.endsWith(cause.message)) lines.push(`Cause: ${cause.message}`);
  return lines.join('\n');
}

/** What to do about the database errors people meet first. */
export function hintForDatabaseError(err: unknown, mode?: string): string | undefined {
  const chain = causeChain(err);
  const matches = (code: string, message: RegExp): boolean =>
    chain.some((e) => (e as { code?: unknown }).code === code || message.test(e.message));

  if (matches('42P01', /no such table|relation "[^"]*" does not exist/i)) {
    return 'Create the tables first, with your migrations or "npx drizzle-kit push".';
  }
  if (mode === 'append' && matches('23505', /unique constraint/i)) {
    return 'The same seed always gives the same rows, so they may be in the database already. Use --mode skipExisting to add only what is missing, or --seed <another value> to add different rows.';
  }
  return undefined;
}

/** The first place in the project's own code that the error passed through. */
function findProjectLocation(err: Error, cwd: string): string | undefined {
  for (const [, url, position] of (err.stack ?? '').matchAll(
    // A compiled file appears as a plain path, any other as a URL
    /(file:\/\/[^\s)]+?|(?<=[(\s])(?:\/|[A-Za-z]:\\)[^)\n]+?):(\d+(?::\d+)?)/g,
  )) {
    if (!url || url.includes('/node_modules/')) continue;
    const relative = path.relative(cwd, url.startsWith('file:') ? fileURLToPath(url) : url);
    if (!relative.startsWith('..')) return `${relative}:${position}`;
  }
  return undefined;
}

const LOOKS_LIKE_MISSING_ENV =
  /undefined|not set|missing|required|must be (set|defined)|invalid.*url|url.*invalid/i;

/** For anything thrown while loading the project or running its seed code. */
export function describeFailure(
  err: unknown,
  options: { readonly cwd: string; readonly envFiles: readonly string[] },
): string {
  if (process.env.THULIR_DEBUG && err instanceof Error) return err.stack ?? err.message;
  if (!(err instanceof Error)) return String(err);
  if (err instanceof CliError || ['InvalidPlanError', 'CellCycleError'].includes(err.name)) {
    return err.message;
  }

  const lines = [formatError(err)];
  const location = findProjectLocation(err, options.cwd);
  if (location) lines.push(`At: ${location}`);
  if ((err as { code?: unknown }).code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') {
    lines.push(
      'Node cannot run this TypeScript syntax by itself. Install "esbuild" as a dev dependency and Thulir will use it.',
    );
  }
  if (/does not provide an export named '[A-Z]/.test(err.message)) {
    lines.push(
      'If that is a type, import it as "import { type Name }", or install "esbuild" as a dev dependency and Thulir will handle it.',
    );
  }
  if (LOOKS_LIKE_MISSING_ENV.test(err.message)) {
    lines.push(
      options.envFiles.length > 0
        ? `If an environment variable is missing, check ${options.envFiles.join(', ')}.`
        : `If an environment variable is missing: there is no .env or .env.local in ${options.cwd}.`,
    );
  }
  lines.push('Set THULIR_DEBUG=1 for the full stack trace.');
  return lines.join('\n');
}
