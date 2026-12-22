import {
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { createThulir } from '../src/index.ts';

// Rows a database accepts can still make no sense together. These tests are about that.

const id = () => uuid('id').primaryKey();
const createdAt = () => timestamp('created_at').notNull();

const orgs = pgTable('orgs', { id: id(), name: text('name').notNull(), createdAt: createdAt() });
const orgId = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const users = pgTable('users', { id: id(), orgId: orgId(), createdAt: createdAt() });
const projects = pgTable('projects', { id: id(), orgId: orgId(), createdAt: createdAt() });
const tasks = pgTable('tasks', {
  id: id(),
  orgId: orgId(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id),
  assigneeId: uuid('assignee_id')
    .notNull()
    .references(() => users.id),
  createdAt: createdAt(),
});
const chats = pgTable('chats', { id: id(), createdAt: createdAt() });
const chatId = () =>
  uuid('chat_id')
    .notNull()
    .references(() => chats.id);
const messages = pgTable('messages', { id: id(), chatId: chatId(), createdAt: createdAt() });
const votes = pgTable(
  'votes',
  {
    chatId: chatId(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id),
  },
  (t) => [primaryKey({ columns: [t.chatId, t.messageId] })],
);
const posts = pgTable('posts', {
  id: id(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
});
const attachments = pgTable('attachments', {
  id: id(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  postId: uuid('post_id')
    .notNull()
    .references(() => posts.id),
});
const comments = pgTable('comments', {
  id: id(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  postId: uuid('post_id')
    .notNull()
    .references(() => posts.id),
});
const products = pgTable('products', { id: id(), orgId: orgId() }, (t) => [
  unique().on(t.id, t.orgId),
]);
const collections = pgTable('collections', { id: id(), orgId: orgId() }, (t) => [
  unique().on(t.id, t.orgId),
]);
const productCollections = pgTable(
  'product_collections',
  {
    productId: uuid('product_id').notNull(),
    collectionId: uuid('collection_id').notNull(),
    orgId: uuid('org_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.productId, t.collectionId] }),
    foreignKey({ columns: [t.productId, t.orgId], foreignColumns: [products.id, products.orgId] }),
    foreignKey({
      columns: [t.collectionId, t.orgId],
      foreignColumns: [collections.id, collections.orgId],
    }),
  ],
);
const reports = pgTable('reports', {
  id: id(),
  name: text('name').notNull(),
  action: text('action').notNull(),
  fontSize: integer('font_size').notNull(),
  pagesPerSide: integer('pages_per_side').notNull(),
  startedAt: timestamp('started_at').notNull(),
  finishedAt: timestamp('finished_at').notNull(),
});

const schema = {
  orgs,
  users,
  projects,
  tasks,
  chats,
  messages,
  votes,
  posts,
  attachments,
  comments,
  products,
  collections,
  productCollections,
  reports,
};
const thulir = createThulir({ schema });
// biome-ignore lint/suspicious/noExplicitAny: the tests read generated rows of any table
type Rows = any[];
const byId = (rows: Rows): Map<string, Rows[number]> => new Map(rows.map((r) => [r.id, r]));

describe('links Thulir chooses', () => {
  it('spread over the declared parents, in any order, without adding more parents', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'spread' });
    const projectRows = plan.addMany(projects, 40);
    const orgRows = plan.addMany(orgs, 8);
    const result = await plan.push({ dryRun: true });

    const owners = new Set((result.get(projectRows) as Rows).map((p) => p.orgId));
    expect(owners.size).toBeGreaterThan(5);
    expect((result.get(orgRows) as Rows).map((o) => o.id)).toEqual(
      expect.arrayContaining([...owners]),
    );
    expect(result.summary.totalRows).toBe(48);
  });

  it('mostly stay put when a parent is added', async () => {
    const link = async (parents: number): Promise<string[]> => {
      const plan = thulir.createPlan(undefined, { seed: 'stable' });
      plan.addMany(orgs, parents);
      const rows = plan.addMany(projects, 60);
      return ((await plan.push({ dryRun: true })).get(rows) as Rows).map((p) => p.orgId);
    };
    const [before, after] = [await link(10), await link(11)];
    expect(before.filter((org, i) => org !== after[i]).length).toBeLessThan(15);
  });

  it('agree with each other', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'agree' });
    plan.addMany(orgs, 5);
    const u = plan.addMany(users, 20);
    const p = plan.addMany(projects, 20);
    const t = plan.addMany(tasks, 60);
    plan.addMany(chats, 6);
    const m = plan.addMany(messages, 30);
    const v = plan.addMany(votes, 20);
    const result = await plan.push({ dryRun: true });

    const user = byId(result.get(u) as Rows);
    const project = byId(result.get(p) as Rows);
    for (const task of result.get(t) as Rows) {
      expect(project.get(task.projectId).orgId).toBe(task.orgId);
      expect(user.get(task.assigneeId).orgId).toBe(task.orgId);
    }
    const message = byId(result.get(m) as Rows);
    const pairs = new Set<string>();
    for (const vote of result.get(v) as Rows) {
      expect(message.get(vote.messageId).chatId).toBe(vote.chatId);
      pairs.add(`${vote.chatId}:${vote.messageId}`);
    }
    expect(pairs.size).toBe(20);
  });

  it('agree with the parent a forEach gives', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'scoped' });
    const o = plan.addMany(orgs, 4);
    // biome-ignore lint/suspicious/noExplicitAny: handles are typed by table
    const refs: any = {};
    plan.forEach(o, () => {
      refs.users = plan.addMany(users, 3);
      refs.projects = plan.addMany(projects, 2);
      refs.tasks = plan.addMany(tasks, 5);
    });
    const result = await plan.push({ dryRun: true });
    const user = byId(result.get(refs.users) as Rows);
    const project = byId(result.get(refs.projects) as Rows);
    const rows = result.get(refs.tasks) as Rows;
    expect(rows).toHaveLength(20);
    for (const task of rows) {
      expect(project.get(task.projectId).orgId).toBe(task.orgId);
      expect(user.get(task.assigneeId).orgId).toBe(task.orgId);
    }
    expect(result.summary.totalRows).toBe(4 + 4 * 10);
  });

  it('never replace a parent the user chose', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'explicit' });
    const [a, b] = [plan.add(orgs), plan.add(orgs)];
    const project = plan.add(projects, { orgId: a });
    const task = plan.add(tasks, { orgId: b, projectId: project });
    const result = await plan.push({ dryRun: true });
    expect((result.get(task) as Rows[number]).orgId).toBe((result.get(b) as Rows[number]).id);
    expect((result.get(task) as Rows[number]).projectId).toBe(
      (result.get(project) as Rows[number]).id,
    );
  });

  it('keep files with their owner, but let people comment on the posts of others', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'people' });
    plan.addMany(users, 10);
    const postRows = plan.addMany(posts, 20);
    const a = plan.addMany(attachments, 30);
    const c = plan.addMany(comments, 30);
    const result = await plan.push({ dryRun: true });
    const post = byId(result.get(postRows) as Rows);
    for (const row of result.get(a) as Rows) expect(post.get(row.postId).userId).toBe(row.userId);
    const byOthers = (result.get(c) as Rows).filter((r) => post.get(r.postId).userId !== r.userId);
    expect(byOthers.length).toBeGreaterThan(20);
  });

  it('add a matching parent when composite keys leave no valid pair', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'composite' });
    plan.addMany(orgs, 10);
    const productRows = plan.addMany(products, 10);
    const collectionRows = plan.addMany(collections, 10);
    const rows = plan.addMany(productCollections, 30);
    const result = await plan.push({ dryRun: true });
    const links = result.get(rows) as Rows;
    expect(new Set(links.map((l) => `${l.productId}:${l.collectionId}`)).size).toBe(30);
    const product = byId(result.get(productRows) as Rows);
    const collection = byId(result.get(collectionRows) as Rows);
    // Parents that were added are not in these handles; the database checks the rest
    for (const link of links) {
      expect(product.get(link.productId)?.orgId ?? link.orgId).toBe(link.orgId);
      expect(collection.get(link.collectionId)?.orgId ?? link.orgId).toBe(link.orgId);
    }
  });

  it('agree in fillRemaining too', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'fill' });
    const m = plan.addMany(messages, 30);
    plan.addMany(chats, 6);
    plan.fillRemaining({ count: 5 });
    const result = await plan.push({ dryRun: true, showSamples: true });
    expect((result.get(m) as Rows).length).toBe(30);
    const votesSummary = result.summary.tables.find((x) => x.tableName === 'votes');
    expect(votesSummary?.samples?.length).toBeGreaterThan(0);
    const message = byId(result.get(m) as Rows);
    for (const vote of votesSummary?.samples ?? []) {
      expect(message.get(vote.messageId).chatId).toBe(vote.chatId);
    }
  });
});

it('fillRemaining leaves an optional link empty rather than crossing organizations', async () => {
  const boards = pgTable('boards', {
    id: id(),
    orgId: orgId(),
    projectId: uuid('project_id').references(() => projects.id),
    reviewerId: uuid('reviewer_id').references(() => users.id),
  });
  const plan = createThulir({ schema: { orgs, users, projects, boards } }).createPlan(undefined, {
    seed: 'optional',
  });
  plan.addMany(orgs, 6);
  const u = plan.addMany(users, 6);
  const p = plan.addMany(projects, 6);
  plan.fillRemaining({ count: 3 });
  const result = await plan.push({ dryRun: true, showSamples: true });
  const user = byId(result.get(u) as Rows);
  const project = byId(result.get(p) as Rows);
  const samples = result.summary.tables.find((t) => t.tableName === 'boards')?.samples as Rows;
  expect(samples).toHaveLength(3);
  for (const board of samples) {
    expect(project.get(board.projectId)?.orgId ?? board.orgId).toBe(board.orgId);
    expect(user.get(board.reviewerId)?.orgId ?? board.orgId).toBe(board.orgId);
  }
});

describe('dates and values', () => {
  it('create children after their parents', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'dates' });
    const o = plan.addMany(orgs, 5);
    const u = plan.addMany(users, 30);
    const t = plan.addMany(tasks, 60);
    const result = await plan.push({ dryRun: true });
    const org = byId(result.get(o) as Rows);
    const user = byId(result.get(u) as Rows);
    for (const row of user.values())
      expect(row.createdAt >= org.get(row.orgId).createdAt).toBe(true);
    for (const row of result.get(t) as Rows) {
      expect(row.createdAt >= user.get(row.assigneeId).createdAt).toBe(true);
    }
  });

  it('lets a parent derive its date from its children', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'cycle' });
    const o = plan.add(orgs, {
      createdAt: ({ children }) =>
        new Date(Math.min(...children(users).map((c) => (c.createdAt as Date).getTime()))),
    });
    const u = plan.addMany(users, 5, { orgId: o });
    const result = await plan.push({ dryRun: true });
    const { createdAt: created } = result.get(o) as Rows[number];
    for (const row of result.get(u) as Rows) expect(row.createdAt >= created).toBe(true);
  });

  it('uses readable names and sensible numbers', async () => {
    const plan = thulir.createPlan(undefined, { seed: 'words' });
    const r = plan.addMany(reports, 40);
    for (const row of (await plan.push({ dryRun: true })).get(r) as Rows) {
      expect(row.name).toMatch(/^[A-Z]\w+ [A-Z]\w+ Report$/);
      expect(['created', 'updated', 'deleted', 'viewed', 'exported']).toContain(row.action);
      expect(row.fontSize).toBeGreaterThanOrEqual(12);
      expect(row.fontSize).toBeLessThanOrEqual(24);
      expect(row.pagesPerSide).toBeLessThanOrEqual(10);
      expect(row.finishedAt >= row.startedAt).toBe(true);
    }
  });
});
