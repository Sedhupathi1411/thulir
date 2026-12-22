/**
 * Works out which database a Drizzle instance points at, so `reset` can refuse to clear one the
 * caller did not mean. Reads only client metadata: no queries, no Node-only APIs.
 */
export interface DatabaseTarget {
  /**
   * - `local`: in-process, a local file, or a loopback host
   * - `remote`: a network host we can name
   * - `opaque`: the driver does not reveal where it connects (D1, Neon HTTP, remote libSQL, proxies)
   */
  readonly kind: 'local' | 'remote' | 'opaque';
  /** `host/database` for remote targets, otherwise a driver label such as `d1`. */
  readonly address: string;
}

export interface ResetTargets {
  /** Targets `reset` may clear without naming them each time, e.g. `ep-staging.neon.tech/app`. */
  readonly resettable?: readonly string[];
  /** Targets `reset` must never clear. No option overrides this. */
  readonly protected?: readonly string[];
}

const DRIZZLE_ENTITY_KIND = Symbol.for('drizzle:entityKind');

const LOCAL_SESSIONS: ReadonlyMap<string, string> = new Map([
  ['BetterSQLiteSession', 'better-sqlite3'],
  ['SQLiteBunSession', 'bun-sqlite'],
  ['SQLJsSession', 'sql.js'],
  ['PgliteSession', 'pglite'],
  ['ExpoSQLiteSession', 'expo-sqlite'],
  ['OPSQLiteSession', 'op-sqlite'],
]);

const OPAQUE_SESSIONS: ReadonlyMap<string, string> = new Map([
  ['SQLiteD1Session', 'd1'],
  ['SQLiteDOSession', 'durable-object'],
  ['NeonHttpSession', 'neon-http'],
  ['SQLiteRemoteSession', 'sqlite-proxy'],
  ['PgRemoteSession', 'pg-proxy'],
  ['MySqlRemoteSession', 'mysql-proxy'],
]);

const LOOPBACK_HOST =
  /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|::1|\[::1\]|host\.docker\.internal)$/i;

const CONNECTION_URL =
  /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#]*@)?(\[[^\]]+\]|[^:/?#]*)(?::\d+)?(?:\/([^?#]*))?(?:\?([^#]*))?/i;

type Bag = Readonly<Record<string, unknown>>;

function asBag(value: unknown): Bag | undefined {
  return (typeof value === 'object' && value !== null) || typeof value === 'function'
    ? (value as Bag)
    : undefined;
}

function firstString(value: unknown): string | undefined {
  const candidate = Array.isArray(value) && value.length === 1 ? value[0] : value;
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : undefined;
}

export function getDrizzleSessionKind(db: unknown): string | undefined {
  const session = asBag(asBag(db)?.session);
  const ctor = session?.constructor as unknown as Readonly<Record<symbol, unknown>> | undefined;
  const kind = ctor?.[DRIZZLE_ENTITY_KIND];
  return typeof kind === 'string' ? kind : undefined;
}

function fromHost(host: string, database: string | undefined): DatabaseTarget {
  // A leading slash is a Unix socket directory
  const isLocal = host.startsWith('/') || LOOPBACK_HOST.test(host);
  return {
    kind: isLocal ? 'local' : 'remote',
    address: `${host}${database ? `/${database}` : ''}`.toLowerCase(),
  };
}

function fromConnectionOptions(options: Bag | undefined): DatabaseTarget | undefined {
  if (!options) return undefined;

  const url = firstString(options.connectionString);
  if (url) {
    const match = CONNECTION_URL.exec(url);
    // `?host=` overrides the authority in some drivers, so do not trust the visible one
    if (!match?.[1] || /(?:^|&)host=/i.test(match[3] ?? '')) return undefined;
    return fromHost(match[1], match[2] || undefined);
  }

  const host = firstString(options.host);
  return host ? fromHost(host, firstString(options.database)) : undefined;
}

export function describeTarget(db: unknown): DatabaseTarget {
  const kind = getDrizzleSessionKind(db);
  const localLabel = kind ? LOCAL_SESSIONS.get(kind) : undefined;
  if (localLabel) return { kind: 'local', address: localLabel };
  const opaqueLabel = kind ? OPAQUE_SESSIONS.get(kind) : undefined;
  if (opaqueLabel) return { kind: 'opaque', address: opaqueLabel };

  const client = asBag(asBag(db)?.$client) ?? asBag(asBag(asBag(db)?.session)?.client);

  if (kind === 'LibSQLSession') {
    return client?.protocol === 'file'
      ? { kind: 'local', address: 'libsql-file' }
      : { kind: 'opaque', address: 'libsql' };
  }

  const config = asBag(client?.config);
  return (
    fromConnectionOptions(asBag(client?.options)) ??
    fromConnectionOptions(asBag(config?.connectionConfig) ?? config) ??
    fromConnectionOptions(client) ?? {
      kind: 'opaque',
      address: kind ? kind.replace(/Session$/, '').toLowerCase() : 'unknown',
    }
  );
}

/** Matches a full address, or every database on a host when the pattern has no `/`. */
function matchesTarget(pattern: string, address: string): boolean {
  const wanted = pattern.trim().toLowerCase();
  return wanted.length > 0 && (wanted === address || address.startsWith(`${wanted}/`));
}

export type ResetDecision =
  | { readonly allowed: true; readonly address: string }
  | {
      readonly allowed: false;
      readonly address: string;
      readonly reason: 'protected' | 'mismatch' | 'unnamed';
      readonly message: string;
    };

/**
 * Decides whether `reset` may clear this database.
 *
 * @param named the target the caller says this is; `local` matches any local database. For opaque drivers it is the only identity
 * available, so it is also what `resettable` and `protected` are matched against.
 */
export function decideReset(
  target: DatabaseTarget,
  named: string | undefined,
  targets: ResetTargets | undefined,
): ResetDecision {
  const name = named?.trim().toLowerCase() || undefined;
  const address = target.kind === 'opaque' && name ? name : target.address;
  const identities = [target.address, address, ...(name ? [name] : [])];

  if (targets?.protected?.some((p) => identities.some((id) => matchesTarget(p, id)))) {
    return {
      allowed: false,
      address,
      reason: 'protected',
      message: `Refusing to reset "${address}": it is listed in targets.protected.`,
    };
  }

  const matchesName = name === target.address || (name === 'local' && target.kind === 'local');
  if (name && target.kind !== 'opaque' && !matchesName) {
    return {
      allowed: false,
      address,
      reason: 'mismatch',
      message: `Refusing to reset: expected target "${name}" but this connection points at "${target.address}".`,
    };
  }

  if (
    target.kind === 'local' ||
    name ||
    targets?.resettable?.some((pattern) => matchesTarget(pattern, target.address))
  ) {
    return { allowed: true, address };
  }

  return {
    allowed: false,
    address,
    reason: 'unnamed',
    message:
      target.kind === 'opaque'
        ? `Refusing to reset: the "${address}" driver does not reveal which database it is connected to. ` +
          `Name it with the \`target\` option (e.g. target: 'local' or target: '${address}-staging'), or add '${address}' to targets.resettable if every database used with it may be cleared.`
        : `Refusing to reset remote database "${address}". If that is the one you mean, pass target: '${address}' ` +
          'or add it to targets.resettable in createThulir().',
  };
}
