/** The part of SQL that CHECK constraints commonly use. Column names are SQL names. */
export type CheckExpr =
  | { readonly kind: 'literal'; readonly value: string | number | boolean | null }
  | { readonly kind: 'column'; readonly name: string }
  | { readonly kind: 'not'; readonly expr: CheckExpr }
  | { readonly kind: 'and' | 'or'; readonly items: readonly CheckExpr[] }
  | { readonly kind: 'isNull'; readonly expr: CheckExpr }
  | { readonly kind: 'isBoolean'; readonly expr: CheckExpr; readonly value: boolean }
  | {
      readonly kind: 'compare';
      readonly op: CompareOp;
      readonly left: CheckExpr;
      readonly right: CheckExpr;
    }
  /** `IS NOT DISTINCT FROM`: equality where two nulls are equal. */
  | { readonly kind: 'same'; readonly left: CheckExpr; readonly right: CheckExpr }
  | { readonly kind: 'in'; readonly expr: CheckExpr; readonly items: readonly CheckExpr[] }
  /** `value = ANY(array_column)` */
  | { readonly kind: 'contains'; readonly expr: CheckExpr; readonly array: CheckExpr }
  | {
      readonly kind: 'match';
      readonly expr: CheckExpr;
      readonly pattern: string;
      readonly ignoreCase: boolean;
    }
  | { readonly kind: 'call'; readonly name: string; readonly args: readonly CheckExpr[] }
  | {
      readonly kind: 'case';
      readonly whens: readonly { readonly when: CheckExpr; readonly result: CheckExpr }[];
      readonly otherwise: CheckExpr;
    }
  | {
      readonly kind: 'arithmetic';
      readonly op: '+' | '-' | '*' | '/' | '%';
      readonly left: CheckExpr;
      readonly right: CheckExpr;
    }
  | { readonly kind: 'cast'; readonly expr: CheckExpr; readonly type: string };

export type CompareOp = '=' | '<>' | '<' | '<=' | '>' | '>=';

interface Token {
  readonly type: 'string' | 'quoted' | 'word' | 'number' | 'symbol' | 'end';
  readonly text: string;
}

const TOKEN_PATTERN =
  /\s+|--[^\n]*|[eE]'((?:[^'\\]|''|\\.)*)'|'((?:[^']|'')*)'|"((?:[^"]|"")*)"|`([^`]*)`|([A-Za-z_][\w$]*)|(\d+(?:\.\d+)?)|(::|->>|->|#>>|#>|\|\||<=|>=|<>|!=|!~\*|!~|~\*|~|[-+*/%=<>(),.[\]])/y;

function tokenize(sqlText: string): Token[] | undefined {
  const tokens: Token[] = [];
  TOKEN_PATTERN.lastIndex = 0;
  while (TOKEN_PATTERN.lastIndex < sqlText.length) {
    const match = TOKEN_PATTERN.exec(sqlText);
    if (!match) return undefined;
    const [, escaped, str, quoted, backtick, word, num, symbol] = match;
    if (escaped !== undefined) {
      const text = escaped
        .replace(/''/g, "'")
        .replace(
          /\\(.)/gs,
          (_all, char) => (({ n: '\n', t: '\t', r: '\r' }) as Record<string, string>)[char] ?? char,
        );
      tokens.push({ type: 'string', text });
    } else if (str !== undefined) tokens.push({ type: 'string', text: str.replace(/''/g, "'") });
    else if (quoted !== undefined || backtick !== undefined) {
      tokens.push({ type: 'quoted', text: quoted?.replace(/""/g, '"') ?? backtick ?? '' });
    } else if (word !== undefined) tokens.push({ type: 'word', text: word });
    else if (num !== undefined) tokens.push({ type: 'number', text: num });
    else if (symbol !== undefined) tokens.push({ type: 'symbol', text: symbol });
  }
  tokens.push({ type: 'end', text: '' });
  return tokens;
}

class UnsupportedSql extends Error {}

function likeToRegExp(pattern: string): string {
  const body = pattern.replace(
    /\\(.)|([%_])|([.*+?^${}()|[\]\\])/g,
    (_all, escaped, wild, special) => {
      if (wild) return wild === '%' ? '.*' : '.';
      const char = escaped ?? special;
      return /\w/.test(char) ? char : `\\${char}`;
    },
  );
  return `^${body}$`;
}

class Parser {
  private readonly tokens: readonly Token[];
  private position = 0;

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  parse(): CheckExpr {
    const expr = this.parseOr();
    if (this.peek().type !== 'end') throw new UnsupportedSql();
    return expr;
  }

  private peek(offset = 0): Token {
    return this.tokens[this.position + offset] ?? { type: 'end', text: '' };
  }

  private takeWord(...words: string[]): boolean {
    const matches = words.every((word, i) => {
      const token = this.peek(i);
      return token.type === 'word' && token.text.toUpperCase() === word;
    });
    if (matches) this.position += words.length;
    return matches;
  }

  private takeSymbol(...symbols: string[]): string | undefined {
    const token = this.peek();
    if (token.type !== 'symbol' || !symbols.includes(token.text)) return undefined;
    this.position++;
    return token.text;
  }

  private expectSymbol(symbol: string): void {
    if (!this.takeSymbol(symbol)) throw new UnsupportedSql();
  }

  private parseOr(): CheckExpr {
    const items = [this.parseAnd()];
    while (this.takeWord('OR')) items.push(this.parseAnd());
    return items.length === 1 ? (items[0] as CheckExpr) : { kind: 'or', items };
  }

  private parseAnd(): CheckExpr {
    const items = [this.parseNot()];
    while (this.takeWord('AND')) items.push(this.parseNot());
    return items.length === 1 ? (items[0] as CheckExpr) : { kind: 'and', items };
  }

  private parseNot(): CheckExpr {
    if (this.takeWord('NOT')) return { kind: 'not', expr: this.parseNot() };
    return this.parsePredicate();
  }

  private parsePredicate(): CheckExpr {
    let left = this.parseSum();
    for (;;) {
      const next = this.parsePredicateSuffix(left);
      if (!next) return left;
      left = next;
    }
  }

  private parsePredicateSuffix(left: CheckExpr): CheckExpr | undefined {
    if (this.takeWord('IS')) {
      const negated = this.takeWord('NOT');
      const wrap = (expr: CheckExpr): CheckExpr => (negated ? { kind: 'not', expr } : expr);
      if (this.takeWord('NULL')) return wrap({ kind: 'isNull', expr: left });
      if (this.takeWord('TRUE')) return wrap({ kind: 'isBoolean', expr: left, value: true });
      if (this.takeWord('FALSE')) return wrap({ kind: 'isBoolean', expr: left, value: false });
      if (this.takeWord('DISTINCT', 'FROM')) {
        const same: CheckExpr = { kind: 'same', left, right: this.parseSum() };
        return negated ? same : { kind: 'not', expr: same };
      }
      throw new UnsupportedSql();
    }

    const start = this.position;
    const negated = this.takeWord('NOT');
    const wrap = (expr: CheckExpr): CheckExpr => (negated ? { kind: 'not', expr } : expr);
    if (this.takeWord('IN')) {
      this.expectSymbol('(');
      return wrap({ kind: 'in', expr: left, items: this.parseList(')') });
    }
    if (this.takeWord('BETWEEN')) {
      const low = this.parseSum();
      if (!this.takeWord('AND')) throw new UnsupportedSql();
      const high = this.parseSum();
      return wrap({
        kind: 'and',
        items: [
          { kind: 'compare', op: '>=', left, right: low },
          { kind: 'compare', op: '<=', left, right: high },
        ],
      });
    }
    for (const word of ['LIKE', 'ILIKE']) {
      if (this.takeWord(word)) {
        const pattern = likeToRegExp(this.parsePatternText());
        return wrap({ kind: 'match', expr: left, pattern, ignoreCase: word === 'ILIKE' });
      }
    }
    if (negated) {
      this.position = start;
      return undefined;
    }

    const match = this.takeSymbol('~', '~*', '!~', '!~*');
    if (match) {
      const expr: CheckExpr = {
        kind: 'match',
        expr: left,
        pattern: this.parsePatternText(),
        ignoreCase: match.endsWith('*'),
      };
      return match.startsWith('!') ? { kind: 'not', expr } : expr;
    }

    const op = this.takeSymbol('=', '<>', '!=', '<=', '>=', '<', '>');
    if (!op) return undefined;
    if (op === '=' && this.takeWord('ANY')) {
      this.expectSymbol('(');
      if (!this.takeWord('ARRAY')) {
        const array = this.parseSum();
        this.expectSymbol(')');
        return { kind: 'contains', expr: left, array };
      }
      this.expectSymbol('[');
      const items = this.parseList(']');
      this.skipCasts();
      this.expectSymbol(')');
      return { kind: 'in', expr: left, items };
    }
    return {
      kind: 'compare',
      op: (op === '!=' ? '<>' : op) as CompareOp,
      left,
      right: this.parseSum(),
    };
  }

  private parsePatternText(): string {
    const token = this.peek();
    if (token.type !== 'string') throw new UnsupportedSql();
    this.position++;
    this.skipCasts();
    return token.text;
  }

  private parseList(close: ')' | ']'): CheckExpr[] {
    const items: CheckExpr[] = [];
    if (this.takeSymbol(close)) return items;
    do items.push(this.parseOr());
    while (this.takeSymbol(','));
    this.expectSymbol(close);
    return items;
  }

  private parseSum(): CheckExpr {
    let left = this.parseProduct();
    for (;;) {
      const op = this.takeSymbol('+', '-') as '+' | '-' | undefined;
      if (!op) return left;
      left = { kind: 'arithmetic', op, left, right: this.parseProduct() };
    }
  }

  private parseProduct(): CheckExpr {
    let left = this.parseCast();
    for (;;) {
      const op = this.takeSymbol('*', '/', '%') as '*' | '/' | '%' | undefined;
      if (!op) return left;
      left = { kind: 'arithmetic', op, left, right: this.parseCast() };
    }
  }

  private parseCast(): CheckExpr {
    let expr = this.parsePrimary();
    for (;;) {
      const json = this.takeSymbol('->', '->>', '#>', '#>>', '||');
      // Read but not evaluated, so that the rest of the check still is
      if (json) expr = { kind: 'call', name: json, args: [expr, this.parsePrimary()] };
      else if (this.takeSymbol('::')) expr = { kind: 'cast', expr, type: this.parseTypeName() };
      else return expr;
    }
  }

  private skipCasts(): void {
    while (this.takeSymbol('::')) this.parseTypeName();
  }

  private parseTypeName(): string {
    const token = this.peek();
    if (token.type !== 'word' && token.type !== 'quoted') throw new UnsupportedSql();
    this.position++;
    if (this.takeSymbol('(')) this.parseList(')');
    if (this.takeSymbol('[')) {
      this.expectSymbol(']');
      return `${token.text.toLowerCase()}[]`;
    }
    return token.text.toLowerCase();
  }

  private parsePrimary(): CheckExpr {
    const token = this.peek();
    if (this.takeSymbol('(')) {
      const expr = this.parseOr();
      this.expectSymbol(')');
      return expr;
    }
    if (this.takeSymbol('-')) {
      const expr = this.parsePrimary();
      if (expr.kind !== 'literal' || typeof expr.value !== 'number') throw new UnsupportedSql();
      return { kind: 'literal', value: -expr.value };
    }
    if (token.type === 'string') {
      this.position++;
      return { kind: 'literal', value: token.text };
    }
    if (token.type === 'number') {
      this.position++;
      return { kind: 'literal', value: Number(token.text) };
    }
    if (token.type === 'word') {
      const word = token.text.toUpperCase();
      if (word === 'TRUE' || word === 'FALSE') {
        this.position++;
        return { kind: 'literal', value: word === 'TRUE' };
      }
      if (word === 'NULL') {
        this.position++;
        return { kind: 'literal', value: null };
      }
      if (word === 'CASE') return this.parseCase();
      if (this.peek(1).text === '(' && this.peek(1).type === 'symbol') {
        this.position += 2;
        return { kind: 'call', name: token.text.toLowerCase(), args: this.parseList(')') };
      }
    }
    if (token.type === 'word' || token.type === 'quoted') {
      this.position++;
      let name = token.text;
      while (this.takeSymbol('.')) {
        const part = this.peek();
        if (part.type !== 'word' && part.type !== 'quoted') throw new UnsupportedSql();
        this.position++;
        name = part.text;
      }
      return { kind: 'column', name };
    }
    throw new UnsupportedSql();
  }

  private parseCase(): CheckExpr {
    this.position++;
    const subject = this.peek().text.toUpperCase() === 'WHEN' ? undefined : this.parseOr();
    const whens: { when: CheckExpr; result: CheckExpr }[] = [];
    while (this.takeWord('WHEN')) {
      const condition = this.parseOr();
      if (!this.takeWord('THEN')) throw new UnsupportedSql();
      whens.push({
        when: subject ? { kind: 'compare', op: '=', left: subject, right: condition } : condition,
        result: this.parseOr(),
      });
    }
    const otherwise: CheckExpr = this.takeWord('ELSE')
      ? this.parseOr()
      : { kind: 'literal', value: null };
    if (!this.takeWord('END') || whens.length === 0) throw new UnsupportedSql();
    return { kind: 'case', whens, otherwise };
  }
}

/** Parses a CHECK expression, or returns undefined when it uses SQL that Thulir does not read. */
export function parseCheck(sqlText: string): CheckExpr | undefined {
  const tokens = tokenize(sqlText);
  if (!tokens) return undefined;
  try {
    return new Parser(tokens).parse();
  } catch (err) {
    if (err instanceof UnsupportedSql) return undefined;
    throw err;
  }
}

function childrenOf(expr: CheckExpr): readonly CheckExpr[] {
  switch (expr.kind) {
    case 'literal':
    case 'column':
      return [];
    case 'not':
    case 'isNull':
    case 'isBoolean':
    case 'match':
    case 'cast':
      return [expr.expr];
    case 'and':
    case 'or':
      return expr.items;
    case 'compare':
    case 'same':
    case 'arithmetic':
      return [expr.left, expr.right];
    case 'in':
      return [expr.expr, ...expr.items];
    case 'contains':
      return [expr.expr, expr.array];
    case 'call':
      return expr.args;
    case 'case':
      return [...expr.whens.flatMap((w) => [w.when, w.result]), expr.otherwise];
  }
}

export function columnsInCheck(expr: CheckExpr, found = new Set<string>()): Set<string> {
  if (expr.kind === 'column') found.add(expr.name);
  for (const child of childrenOf(expr)) columnsInCheck(child, found);
  return found;
}
