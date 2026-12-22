import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
  integer,
  numeric,
  pgTable,
  primaryKey,
  serial,
  text,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import {
  check as sqliteCheck,
  integer as sqliteInteger,
  sqliteTable,
  text as sqliteText,
} from 'drizzle-orm/sqlite-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createThulir, defineFactory } from '../src/index.ts';
import { drizzleNodeSqlite } from './node-sqlite.ts';

// Table shapes found in open-source Drizzle projects that a plain plan.addMany() used to fail on

const people = pgTable('people', { id: serial('id').primaryKey(), email: text('email').notNull() });
const teams = pgTable('teams', { id: varchar('id', { length: 255 }).primaryKey() });
const notes = pgTable('notes', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  personId: integer('person_id')
    .notNull()
    .references(() => people.id),
});
const details = pgTable('details', {
  id: uuid('id').primaryKey().defaultRandom(),
  teamId: varchar('team_id', { length: 20 })
    .notNull()
    .$defaultFn(() => 'never-a-real-team')
    .references(() => teams.id),
  score: numeric('score', { precision: 4, scale: 3 }).notNull(),
});
const bindings = pgTable(
  'bindings',
  {
    personId: integer('person_id')
      .notNull()
      .references(() => people.id),
    provider: text('provider', { enum: ['github', 'google'] }).notNull(),
  },
  (t) => [unique().on(t.personId, t.provider)],
);
const members = pgTable('members', {
  personId: integer('person_id')
    .primaryKey()
    .references(() => people.id),
});
const badges = pgTable('badges', {
  id: serial('id').primaryKey(),
  memberId: integer('member_id')
    .notNull()
    .references(() => members.personId),
});
const placements = pgTable(
  'placements',
  {
    personId: integer('person_id').references(() => people.id),
    teamId: varchar('team_id').references(() => teams.id),
    slot: integer('slot')
      .notNull()
      .references(() => notes.id),
  },
  (t) => [primaryKey({ columns: [t.personId, t.teamId, t.slot] })],
);
const files = pgTable(
  'files',
  {
    id: serial('id').primaryKey(),
    personId: integer('person_id').references(() => people.id),
    teamId: varchar('team_id').references(() => teams.id),
    color: text('color').notNull(),
    isPublic: boolean('is_public').notNull(),
    publicSlug: text('public_slug'),
  },
  (t) => [
    check('one_owner', sql`num_nonnulls(${t.personId}, ${t.teamId}) = 1`),
    check('color_format', sql`${t.color} ~ '^#[0-9a-f]{6}$'`),
    check('public_has_slug', sql`${t.isPublic} = (${t.publicSlug} IS NOT NULL)`),
    uniqueIndex('slug_per_owner').on(t.publicSlug, sql`coalesce(${t.teamId}, '')`),
  ],
);
const folders = pgTable(
  'folders',
  {
    id: serial('id').primaryKey(),
    spaceId: integer('space_id').notNull(),
    coverId: integer('cover_id').references((): AnyPgColumn => pages.id),
  },
  (t) => [unique().on(t.id, t.spaceId)],
);
const pages = pgTable(
  'pages',
  {
    id: serial('id').primaryKey(),
    spaceId: integer('space_id').notNull(),
    folderId: integer('folder_id'),
  },
  (t) => [
    foreignKey({ columns: [t.folderId, t.spaceId], foreignColumns: [folders.id, folders.spaceId] }),
  ],
);

const schema = {
  people,
  teams,
  notes,
  details,
  bindings,
  members,
  badges,
  placements,
  files,
  folders,
  pages,
};
const thulir = createThulir({ schema });

describe('schemas from real projects', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle>;

  beforeAll(async () => {
    client = new PGlite();
    await client.exec(`
      CREATE TABLE people (id SERIAL PRIMARY KEY, email TEXT NOT NULL);
      CREATE TABLE teams (id VARCHAR(255) PRIMARY KEY);
      CREATE TABLE notes (id SERIAL PRIMARY KEY, title TEXT NOT NULL, person_id INT NOT NULL REFERENCES people);
      CREATE TABLE details (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), team_id VARCHAR(20) NOT NULL REFERENCES teams, score NUMERIC(4, 3) NOT NULL);
      CREATE TABLE bindings (person_id INT NOT NULL REFERENCES people, provider TEXT NOT NULL, UNIQUE (person_id, provider));
      CREATE TABLE members (person_id INT PRIMARY KEY REFERENCES people);
      CREATE TABLE badges (id SERIAL PRIMARY KEY, member_id INT NOT NULL REFERENCES members);
      CREATE TABLE placements (person_id INT REFERENCES people, team_id VARCHAR REFERENCES teams, slot INT REFERENCES notes, PRIMARY KEY (person_id, team_id, slot));
      CREATE TABLE files (id SERIAL PRIMARY KEY, person_id INT REFERENCES people, team_id VARCHAR REFERENCES teams, color TEXT NOT NULL, is_public BOOLEAN NOT NULL, public_slug TEXT,
        CHECK (num_nonnulls(person_id, team_id) = 1), CHECK (color ~ '^#[0-9a-f]{6}$'), CHECK (is_public = (public_slug IS NOT NULL)));
      CREATE UNIQUE INDEX slug_per_owner ON files (public_slug, coalesce(team_id, ''));
      CREATE TABLE folders (id SERIAL PRIMARY KEY, space_id INT NOT NULL, cover_id INT, UNIQUE (id, space_id));
      CREATE TABLE pages (id SERIAL PRIMARY KEY, space_id INT NOT NULL, folder_id INT, FOREIGN KEY (folder_id, space_id) REFERENCES folders (id, space_id));
      ALTER TABLE folders ADD FOREIGN KEY (cover_id) REFERENCES pages;
    `);
    db = drizzle({ client });
  });
  afterAll(() => client.close());

  it('seeds every table without configuration', async () => {
    const everything = thulir.defineScenario('all', (plan) => {
      for (const table of Object.values(schema)) plan.addMany(table, 10);
    });
    await thulir.runScenario(db, everything, { mode: 'reset' });
    for (const table of Object.values(schema)) {
      expect((await db.select().from(table)).length).toBeGreaterThanOrEqual(10);
    }
    const slugs = (await db.select().from(files)).filter((f) => f.isPublic).length;
    expect(slugs).toBeGreaterThan(0);
  });

  it('gives the same ids after every reset', async () => {
    const scenario = thulir.defineScenario('ids', (plan) => plan.addMany(notes, 5));
    const seed = async () => {
      await thulir.runScenario(db, scenario, { mode: 'reset' });
      return db.select().from(notes).orderBy(notes.id);
    };
    const first = await seed();
    expect(first.map((n) => n.id)).toEqual([1, 2, 3, 4, 5]);
    expect(await seed()).toEqual(first);
  });

  it('leaves ids usable when a reset fails and rolls back', async () => {
    const ok = thulir.defineScenario('ok', (plan) => plan.addMany(people, 3));
    await thulir.runScenario(db, ok, { mode: 'reset' });
    const broken = thulir.defineScenario('broken', (plan) => {
      plan.add(files, { color: 'not a color' });
    });
    await expect(thulir.runScenario(db, broken, { mode: 'reset' })).rejects.toThrow();
    const [added] = await db.insert(people).values({ email: 'new@example.com' }).returning();
    expect(added?.id).toBe(4);
  });

  it('never changes a value the user set to satisfy a CHECK', async () => {
    const scenario = thulir.defineScenario('mine', (plan) => {
      plan.addMany(files, 5, { publicSlug: null });
    });
    await thulir.runScenario(db, scenario, { mode: 'reset' });
    expect(await db.select().from(files)).toMatchObject(
      Array.from({ length: 5 }, () => ({ publicSlug: null, isPublic: false })),
    );
  });

  it('skipExisting reports tables it would duplicate, and matchBy prevents it', async () => {
    const scenario = thulir.defineScenario('again', (plan) => plan.addMany(people, 3));
    await thulir.runScenario(db, scenario, { mode: 'reset' });
    const plain = await thulir.runScenario(db, scenario, { mode: 'skipExisting' });
    expect(plain.summary.tables).toMatchObject([{ inserted: 3, duplicatesOnRerun: true }]);

    const matching = createThulir({
      schema,
      factories: [defineFactory(people, { matchBy: people.email })],
    });
    const keyed = matching.defineScenario('again', (plan) => plan.addMany(people, 3));
    await matching.runScenario(db, keyed, { mode: 'reset' });
    const again = await matching.runScenario(db, keyed, { mode: 'skipExisting' });
    expect(again.summary.tables).toMatchObject([{ inserted: 0, skipped: 3 }]);
    expect(again.summary.tables[0]).not.toHaveProperty('duplicatesOnRerun');
  });
});

it('matchBy finds rows other people created, also when the table has a generated key', async () => {
  const client = new PGlite();
  const local = drizzle({ client });
  await client.exec('create table logins (id text primary key, person text, provider text)');
  await client.exec("insert into logins values ('made-by-hand', 'ada', 'password')");
  const logins = pgTable('logins', {
    id: text('id').primaryKey(),
    person: text('person').notNull(),
    provider: text('provider').notNull(),
  });
  const auth = createThulir({
    schema: { logins },
    factories: [defineFactory(logins, { matchBy: [logins.person, logins.provider] })],
  });
  const scenario = auth.defineScenario('logins', (plan) => {
    plan.add(logins, { person: 'ada', provider: 'password' });
    plan.group('others', () => plan.add(logins, { person: 'bob', provider: 'password' }));
  });
  const result = await auth.runScenario(local, scenario, { mode: 'skipExisting' });
  expect(result.summary.tables).toMatchObject([{ inserted: 1, skipped: 1 }]);
  expect((await local.select().from(logins)).map((l) => l.id)).toContain('made-by-hand');
  await client.close();
});

it('restarts AUTOINCREMENT ids on SQLite and satisfies its CHECKs', async () => {
  const jobs = sqliteTable(
    'jobs',
    {
      id: sqliteInteger('id').primaryKey({ autoIncrement: true }),
      state: sqliteText('state').notNull(),
      endedAt: sqliteInteger('ended_at', { mode: 'timestamp' }),
    },
    (t) => [
      sqliteCheck(
        'ended',
        sql`(${t.state} = 'done' and ${t.endedAt} is not null) or (${t.state} = 'open' and ${t.endedAt} is null)`,
      ),
    ],
  );
  const client = new DatabaseSync(':memory:');
  const db = drizzleNodeSqlite(client, { jobs });
  client.exec(`CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, state TEXT NOT NULL, ended_at INTEGER,
    CHECK ((state = 'done' and ended_at is not null) or (state = 'open' and ended_at is null)))`);
  const local = createThulir({ schema: { jobs } });
  const scenario = local.defineScenario('jobs', (plan) => plan.addMany(jobs, 6));
  for (let i = 0; i < 2; i++) {
    await local.runScenario(db, scenario, { mode: 'reset', target: 'local' });
  }
  const rows = await db.select().from(jobs);
  expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(new Set(rows.map((r) => r.state))).toEqual(new Set(['done', 'open']));
});
