import { expect, it } from 'vitest';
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
