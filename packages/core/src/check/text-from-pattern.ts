import type { Prng } from '../seed/prng.ts';

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
const COMMON = LOWER + DIGITS;
const ALL = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));

/**
 * Builds a string for a simple regular expression: groups, alternatives, character classes and
 * quantifiers. Lookarounds are skipped, so callers must still test the result.
 */
export function textFromPattern(pattern: RegExp, prng: Prng): string {
  const source = pattern.source;
  let i = 0;

  const charsMatching = (charPattern: string): string => {
    const test = new RegExp(`^(?:${charPattern})$`, 's');
    const common = Array.from(COMMON).filter((c) => test.test(c));
    const pool = common.length > 0 ? common : ALL.filter((c) => test.test(c));
    return pool.join('');
  };

  const readQuantifier = (): [min: number, max: number] => {
    const match = /^(?:([*+?])|\{(\d+)(,?)(\d*)\})\??/.exec(source.slice(i));
    if (!match) return [1, 1];
    i += match[0].length;
    if (match[1]) return match[1] === '?' ? [0, 1] : match[1] === '*' ? [0, 6] : [1, 8];
    const min = Number(match[2]);
    if (!match[3]) return [min, min];
    return [min, match[4] ? Math.min(Number(match[4]), min + 8) : min + 8];
  };

  const readAtom = (): (() => string) => {
    if (source[i] === '(') {
      i++;
      const lookaround = /^\?(?:<?[=!])/.exec(source.slice(i));
      const prefix = /^\?(?::|<?[=!]|<\w+>)/.exec(source.slice(i));
      if (prefix) i += prefix[0].length;
      const group = readAlternatives();
      i++; // )
      return lookaround ? () => '' : group;
    }
    let atom: string;
    if (source[i] === '[') {
      const match = /^\[\^?\]?(?:\\.|[^\]\\])*\]/s.exec(source.slice(i));
      atom = match?.[0] ?? '[';
    } else {
      atom = source[i] === '\\' ? source.slice(i, i + 2) : (source[i] ?? '');
    }
    i += atom.length;
    if (atom === '^' || atom === '$' || atom === '\\b') return () => '';
    const chars = charsMatching(atom);
    return () => (chars ? prng.pick(Array.from(chars)) : '');
  };

  const readSequence = (): (() => string) => {
    const parts: (() => string)[] = [];
    while (i < source.length && source[i] !== '|' && source[i] !== ')') {
      const atom = readAtom();
      const [min, max] = readQuantifier();
      parts.push(() => Array.from({ length: prng.int(min, max) }, atom).join(''));
    }
    return () => parts.map((part) => part()).join('');
  };

  function readAlternatives(): () => string {
    const options = [readSequence()];
    while (source[i] === '|') {
      i++;
      options.push(readSequence());
    }
    return () => prng.pick(options)();
  }

  return readAlternatives()();
}
