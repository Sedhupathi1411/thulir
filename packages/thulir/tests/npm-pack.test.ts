import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const pkg = fileURLToPath(new URL('../', import.meta.url));

it('puts the README into the package details sent to npm', () => {
  const out = mkdtempSync(join(tmpdir(), 'thulir-pack-'));
  try {
    execFileSync(process.execPath, [join(pkg, '../../scripts/npm-readme.mjs')]);
    // Scripts are skipped so packing does not rebuild while other tests use the build
    execFileSync('pnpm', ['pack', '--config.ignore-scripts=true', '--pack-destination', out], {
      cwd: pkg,
    });
    const version = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version;
    const manifest = execFileSync(
      'tar',
      ['-xzOf', join(out, `thulir-${version}.tgz`), 'package/package.json'],
      { encoding: 'utf8' },
    );

    expect(JSON.parse(manifest).readme).toContain('# Thulir');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
