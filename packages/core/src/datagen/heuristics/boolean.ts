import type { HeuristicInput, InferredColumnRule } from './types.ts';
import { matchesExactOrSuffix, matchesPrefix } from './utils.ts';

const NEGATIVE_FLAG_SUFFIXES = [
  'deleted',
  'archived',
  'banned',
  'suspended',
  'disabled',
  'blocked',
  'revoked',
  'locked',
  'spam',
  'hidden',
] as const;

const BOOLEAN_PREFIXES = [
  'is',
  'has',
  'can',
  'allow',
  'enable',
  'auto',
  'requires',
  'should',
  'show',
  'use',
] as const;

const INTEGER_SAFE_FLAG_SUFFIXES = [
  'verified',
  'enabled',
  'active',
  'confirmed',
  'published',
  'featured',
  'pinned',
  'subscribed',
] as const;

const POSITIVE_FLAG_SUFFIXES = [
  ...INTEGER_SAFE_FLAG_SUFFIXES,
  'completed',
  'public',
  'private',
  'required',
  'default',
  'approved',
  'paid',
  'read',
  'seen',
  'accepted',
  'visible',
  'darkmode',
  'dark_mode',
  'pin',
  'billable',
  'complete',
  'reusable',
] as const;

export function resolveBooleanHeuristic(
  { key }: HeuristicInput,
  mode: 'boolean' | 'integer' = 'boolean',
): InferredColumnRule | undefined {
  const format = (val: boolean): boolean | number => (mode === 'integer' ? (val ? 1 : 0) : val);

  if (matchesExactOrSuffix(key, NEGATIVE_FLAG_SUFFIXES)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason:
        mode === 'integer'
          ? 'inactive/destructive integer flag defaults to 0'
          : 'inactive/destructive flag defaults to false',
      generate: () => format(false),
    };
  }

  const positiveSuffixes = mode === 'integer' ? INTEGER_SAFE_FLAG_SUFFIXES : POSITIVE_FLAG_SUFFIXES;
  if (matchesPrefix(key, BOOLEAN_PREFIXES) || matchesExactOrSuffix(key, positiveSuffixes)) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: mode === 'integer' ? 'integer boolean flag (0/1)' : 'boolean status flag',
      generate: ({ faker }) => format(faker.datatype.boolean()),
    };
  }

  return undefined;
}
