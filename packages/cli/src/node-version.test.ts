import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CLI_VERSION } from './index.ts';
import { unsupportedNodeMessage } from './node-version.ts';

it.each([
  ['20.19.5', false],
  ['22.17.1', false],
  ['22.18.0', true],
  ['23.0.0', true],
  ['24.1.0', true],
])('Node %s supported: %s', (node, supported) => {
  expect(unsupportedNodeMessage({ node }) === undefined).toBe(supported);
});

it('does not judge Bun and Deno by the Node version they report', () => {
  expect(unsupportedNodeMessage({ node: '20.0.0', bun: '1.2.0' })).toBeUndefined();
  expect(unsupportedNodeMessage({ node: '20.0.0', deno: '2.0.0' })).toBeUndefined();
});

it('reports the version of the published package', () => {
  const manifest = new URL('../../thulir/package.json', import.meta.url);
  expect(CLI_VERSION).toBe(JSON.parse(readFileSync(manifest, 'utf8')).version);
});
