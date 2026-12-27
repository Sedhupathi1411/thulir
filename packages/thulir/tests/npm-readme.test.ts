import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = new URL('../../../', import.meta.url);

it('leaves no relative link or image in the README for npm', () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('scripts/npm-readme.mjs', root))]);
  const packed = readFileSync(new URL('packages/thulir/README.md', root), 'utf8');

  expect(packed).not.toMatch(/\]\(\.\/|src="\.\//);
  expect(packed).toContain(
    'src="https://raw.githubusercontent.com/Sedhupathi1411/thulir/main/docs/public/logo.svg"',
  );
});
