import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const entry = createRequire(import.meta.url).resolve('drizzle-orm');
const { version } = JSON.parse(
  readFileSync(path.join(path.dirname(entry), 'package.json'), 'utf8'),
) as { version: string };

/** CI also runs this suite against the next Drizzle major. */
export const DRIZZLE_MAJOR = Number(version.split('.')[0]);
