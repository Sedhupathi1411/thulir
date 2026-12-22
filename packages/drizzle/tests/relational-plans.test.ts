import { DatabaseSync } from 'node:sqlite';
import { eq } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  foreignKey,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { describe, expect, it } from 'vitest';
import { createThulir, defineFactory } from '../src/index.ts';

// --- Full staging-scale schema (mirrors planning/examples/scenario-staging.ts) ---
const plans = sqliteTable('plans', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  priceCents: integer('price_cents').notNull(),
});

const organizations = sqliteTable('organizations', {
  id: text('id').primaryKey(),
  planId: integer('plan_id')
    .notNull()
    .references(() => plans.id),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  currency: text('currency').notNull(),
});

const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  email: text('email').notNull().unique(),
  username: text('username').notNull().unique(),
});

const userProfiles = sqliteTable('user_profiles', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.id),
  handle: text('handle').notNull().unique(),
});

const orgMemberships = sqliteTable(
  'org_memberships',
  {
    orgId: text('org_id')
      .notNull()
      .references(() => organizations.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role', { enum: ['owner', 'admin', 'member'] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);

const products = sqliteTable('products', {
  id: text('id').primaryKey(),
  orgId: text('org_id')
    .notNull()
    .references(() => organizations.id),
  name: text('name').notNull(),
  priceCents: integer('price_cents').notNull(),
});

const orders = sqliteTable('orders', {
  id: text('id').primaryKey(),
  orgId: text('org_id')
    .notNull()
    .references(() => organizations.id),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  totalCents: integer('total_cents').notNull(),
});

const orderItems = sqliteTable('order_items', {
  id: text('id').primaryKey(),
  orderId: text('order_id')
    .notNull()
    .references(() => orders.id),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  quantity: integer('quantity').notNull(),
  unitPriceCents: integer('unit_price_cents').notNull(),
});

const stagingSchema = {
  plans,
  organizations,
  users,
  userProfiles,
  orgMemberships,
  products,
  orders,
  orderItems,
};

function createSqliteHarness<TSchema extends Record<string, unknown>>(
  ddl: string,
  schema: TSchema,
) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys = ON;\n${ddl}`);

  const db = drizzle(
    async (sqlStr, params, method) => {
      const stmt = sqlite.prepare(sqlStr);
      const bound = params as (string | number | Uint8Array | null)[];
      if (method === 'run') {
        stmt.run(...bound);
        return { rows: [] };
      }
      stmt.setReturnArrays(true);
      if (method === 'get') {
        const row = stmt.get(...bound);
        return { rows: row ? (row as unknown[]) : [] };
      }
      return { rows: stmt.all(...bound) as unknown[][] };
    },
    { schema },
  );

  return { db, sqlite };
}

const STAGING_DDL = `
  CREATE TABLE plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    price_cents INTEGER NOT NULL
  );
  CREATE TABLE organizations (
    id TEXT PRIMARY KEY,
    plan_id INTEGER NOT NULL REFERENCES plans(id),
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    currency TEXT NOT NULL
  );
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE
  );
  CREATE TABLE user_profiles (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
    handle TEXT NOT NULL UNIQUE
  );
  CREATE TABLE org_memberships (
    org_id TEXT NOT NULL REFERENCES organizations(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    role TEXT NOT NULL,
    PRIMARY KEY (org_id, user_id)
  );
  CREATE TABLE products (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES organizations(id),
    name TEXT NOT NULL,
    price_cents INTEGER NOT NULL
  );
  CREATE TABLE orders (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES organizations(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    total_cents INTEGER NOT NULL
  );
  CREATE TABLE order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    product_id TEXT NOT NULL REFERENCES products(id),
    quantity INTEGER NOT NULL,
    unit_price_cents INTEGER NOT NULL
  );
`;

describe('Phase 3 — Rich Relational Plans, Circular FKs, skipExisting & Git-Merge Determinism', () => {
  it('runs the full staging-scale scenario (include, group, nested forEach, scoped FK inheritance, connect, pickFrom, 1:1 peers, children aggregate)', async () => {
    const { db } = createSqliteHarness(STAGING_DDL, stagingSchema);

    const userFactory = defineFactory(users, {
      matchBy: users.email,
      columns: {
        username: ({ related }) => related(userProfiles).handle,
      },
    });

    const orderFactory = defineFactory(orders, {
      columns: {
        totalCents: ({ children }) =>
          children(orderItems).reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0),
      },
    });

    const orderItemFactory = defineFactory(orderItems, {
      columns: {
        quantity: ({ faker }) => faker.number.int({ min: 1, max: 4 }),
        unitPriceCents: ({ related }) => related(products).priceCents,
      },
    });

    const thulir = createThulir({
      schema: stagingSchema,
      referenceDate: '2025-01-01T00:00:00.000Z',
      matchers: [
        { match: /Cents$/, generate: ({ faker }) => faker.number.int({ min: 500, max: 5_000 }) },
      ],
      factories: [userFactory, orderFactory, orderItemFactory],
    });

    const baseScenario = thulir.defineScenario('base', (plan) => {
      const pro = plan.upsert(
        plans,
        { slug: 'pro', name: 'Pro', priceCents: 2_900 },
        { on: plans.slug },
      );
      const enterprise = plan.upsert(
        plans,
        { slug: 'enterprise', name: 'Enterprise', priceCents: 9_900 },
        { on: plans.slug },
      );
      return { pro, enterprise };
    });

    const appScenario = thulir.defineScenario(
      'app',
      { seed: 'staging-v1' },
      (plan, opts: { orgs?: number } = {}) => {
        const { pro, enterprise } = plan.include(baseScenario);
        const orgCount = opts.orgs ?? 3;

        const acme = plan.add(organizations, {
          slug: 'acme',
          name: 'Acme Corp',
          planId: enterprise,
        });
        const acmeProducts = plan.addMany(products, 4, { orgId: acme });
        const admin = plan.add(userFactory, { email: 'admin@acme.com' });
        plan.add(userProfiles, { userId: admin, handle: 'acme_admin' });
        plan.add(orgMemberships, { orgId: acme, userId: admin, role: 'owner' });

        plan.group('generated-tenants', () => {
          const orgs = plan.addMany(organizations, orgCount, { planId: pro });
          const poolUsers = plan.addMany(userFactory, orgCount * 3);

          plan.forEach(poolUsers, () => {
            plan.add(userProfiles);
          });

          plan.connect(orgMemberships, poolUsers, orgs, {
            perLeft: { min: 1, max: 2 },
            overrides: {
              role: ({ index }) => (index === 0 ? 'owner' : 'member'),
            },
          });

          plan.forEach(orgs, () => {
            const orgProducts = plan.addMany(products, { min: 2, max: 4 });
            const orgUsers = plan.addMany(userFactory, { min: 2, max: 3 });

            plan.forEach(orgUsers, () => {
              plan.add(userProfiles);
              plan.add(orgMemberships); // inherits both orgId and userId!

              const userOrders = plan.addMany(orderFactory, { min: 1, max: 2 });
              plan.forEach(userOrders, () => {
                plan.addMany(
                  orderItemFactory,
                  { min: 1, max: 3 },
                  { productId: plan.pickFrom(orgProducts) },
                );
              });
            });
          });
        });

        plan.forEach([admin], () => {
          const demoOrders = plan.addMany(orderFactory, 2, { orgId: acme });
          plan.forEach(demoOrders, () => {
            plan.addMany(orderItemFactory, 2, { productId: plan.pickFrom(acmeProducts) });
          });
        });
      },
    );

    const preset = appScenario.with({ orgs: 3 }, { name: 'staging-small' });
    const seeded = await thulir.runScenario(db, preset, { mode: 'reset', target: 'local' });

    const dbOrgs = await db.select().from(organizations);
    const dbProducts = await db.select().from(products);
    const dbOrders = await db.select().from(orders);
    const dbItems = await db.select().from(orderItems);
    const dbMemberships = await db.select().from(orgMemberships);

    expect(dbOrgs).toHaveLength(4); // acme + 3 generated
    expect(dbMemberships.length).toBeGreaterThanOrEqual(1 + 9 + 6);
    expect(seeded.summary.totalRows).toBeGreaterThan(50);

    // Every orderItem's product belongs to the SAME org as its parent order!
    const productOrgById = new Map(dbProducts.map((p) => [p.id, p.orgId]));
    const orderById = new Map(dbOrders.map((o) => [o.id, o]));
    const computedTotalByOrder = new Map<string, number>();

    for (const item of dbItems) {
      const order = orderById.get(item.orderId);
      expect(order).toBeDefined();
      expect(productOrgById.get(item.productId)).toBe(order?.orgId);
      computedTotalByOrder.set(
        item.orderId,
        (computedTotalByOrder.get(item.orderId) ?? 0) + item.quantity * item.unitPriceCents,
      );
    }

    // Every order's totalCents matches the exact sum of its orderItems!
    for (const order of dbOrders) {
      expect(order.totalCents).toBe(computedTotalByOrder.get(order.id) ?? 0);
    }
  });

  it('auto-synthesizes parent chains for minimal test plans (plan.add(orderItems))', async () => {
    const { db } = createSqliteHarness(STAGING_DDL, stagingSchema);
    const thulir = createThulir({
      schema: stagingSchema,
      matchers: [{ match: /Cents$/, generate: () => 1500 }],
    });

    const plan = thulir.createPlan(db, { seed: 'auto-parents' });
    const item = plan.add(orderItems);
    const seeded = await plan.push({ mode: 'reset', target: 'local' });

    expect(seeded.get(item).id).toBeTypeOf('string');
    expect(await db.select().from(plans)).toHaveLength(1);
    expect(await db.select().from(organizations)).toHaveLength(1);
    expect(await db.select().from(users)).toHaveLength(1);
    expect(await db.select().from(products)).toHaveLength(1);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(orderItems)).toHaveLength(1);
  });

  it('preserves human edits and hydrates pre-existing rows in stateless skipExisting mode', async () => {
    const { db } = createSqliteHarness(STAGING_DDL, stagingSchema);

    const userFactory = defineFactory(users, {
      matchBy: users.email,
      columns: {
        firstName: 'SeededFirst',
      },
    });

    const thulir = createThulir({
      schema: stagingSchema,
      factories: [userFactory],
      matchers: [{ match: /Cents$/, generate: () => 1000 }],
    });

    // Simulate pre-existing staging data (with a custom manually-assigned org ID & edited name!)
    const [existingPlan] = await db
      .insert(plans)
      .values({ slug: 'pro', name: 'Pro', priceCents: 2900 })
      .returning();
    await db.insert(organizations).values({
      id: 'manual-staging-org-id',
      planId: existingPlan?.id ?? 1,
      slug: 'acme',
      name: 'Human Edited Acme',
      currency: 'USD',
    });

    const plan = thulir.createPlan(db, { seed: 'skip-v1' });
    const pro = plan.upsert(
      plans,
      { slug: 'pro', name: 'Pro', priceCents: 2900 },
      { on: plans.slug },
    );
    const acme = plan.add(organizations, {
      slug: 'acme',
      name: 'Default Seed Acme',
      planId: pro,
    });
    const newOrg = plan.add(organizations, {
      slug: 'beta',
      name: 'Beta Corp',
      planId: pro,
    });
    const alice = plan.add(userFactory, { email: 'alice@acme.com' });
    plan.add(orgMemberships, { orgId: acme, userId: alice, role: 'owner' });

    const firstRun = await plan.push({ mode: 'skipExisting' });

    // acme was skipped (preserved human edit + manual PK!) while beta was inserted
    expect(firstRun.get(acme).id).toBe('manual-staging-org-id');
    expect(firstRun.get(acme).name).toBe('Human Edited Acme');
    expect(firstRun.get(newOrg).name).toBe('Beta Corp');

    const orgSummary = firstRun.summary.tables.find((t) => t.tableName === 'organizations');
    expect(orgSummary).toMatchObject({ inserted: 1, skipped: 1 });

    // Child orgMemberships linked to the hydrated manual-staging-org-id!
    const memberships = await db.select().from(orgMemberships);
    expect(memberships).toEqual([
      { orgId: 'manual-staging-org-id', userId: firstRun.get(alice).id, role: 'owner' },
    ]);

    // Simulate a manual edit on alice, then rerun the exact same plan in skipExisting mode
    await db
      .update(users)
      .set({ firstName: 'HumanEditedAlice' })
      .where(eq(users.email, 'alice@acme.com'));

    const plan2 = thulir.createPlan(db, { seed: 'skip-v1' });
    const pro2 = plan2.upsert(
      plans,
      { slug: 'pro', name: 'Pro', priceCents: 2900 },
      { on: plans.slug },
    );
    const acme2 = plan2.add(organizations, {
      slug: 'acme',
      name: 'Default Seed Acme',
      planId: pro2,
    });
    plan2.add(organizations, { slug: 'beta', name: 'Beta Corp', planId: pro2 });
    const alice2 = plan2.add(userFactory, { email: 'alice@acme.com' });
    plan2.add(orgMemberships, { orgId: acme2, userId: alice2, role: 'owner' });

    const secondRun = await plan2.push({ mode: 'skipExisting' });
    expect(secondRun.get(alice2).firstName).toBe('HumanEditedAlice');
    expect(secondRun.summary.tables.find((t) => t.tableName === 'users')).toMatchObject({
      inserted: 0,
      skipped: 1,
    });
  });

  it('handles 1-table self-referencing FKs and 2-table nullable circular FKs cleanly across resets', async () => {
    const employees = sqliteTable('employees', {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
      managerId: text('manager_id').references((): AnySQLiteColumn => employees.id),
    });

    const teams = sqliteTable('teams', {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
      leadId: text('lead_id').references((): AnySQLiteColumn => teamMembers.id),
    });

    const teamMembers = sqliteTable('team_members', {
      id: text('id').primaryKey(),
      teamId: text('team_id')
        .notNull()
        .references((): AnySQLiteColumn => teams.id),
      name: text('name').notNull(),
    });

    const circularSchema = { employees, teams, teamMembers };
    const { db } = createSqliteHarness(
      `
      CREATE TABLE employees (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        manager_id TEXT REFERENCES employees(id)
      );
      CREATE TABLE teams (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        lead_id TEXT REFERENCES team_members(id)
      );
      CREATE TABLE team_members (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL REFERENCES teams(id),
        name TEXT NOT NULL
      );
      `,
      circularSchema,
    );

    const teamFactory = defineFactory(teams, {
      columns: {
        leadId: ({ children }) => children(teamMembers)[0]?.id ?? null,
      },
    });

    const thulir = createThulir({
      schema: circularSchema,
      factories: [teamFactory],
    });

    const runOnce = async () => {
      const plan = thulir.createPlan(db, { seed: 'circular-v1' });
      const ceo = plan.add(employees, { name: 'CEO' });
      const vp = plan.add(employees, { name: 'VP Eng', managerId: ceo });

      const coreTeam = plan.add(teamFactory, { name: 'Core' });
      const lead = plan.add(teamMembers, { teamId: coreTeam, name: 'Lead Dev' });
      plan.add(teamMembers, { teamId: coreTeam, name: 'Dev 2' });

      const seeded = await plan.push({ mode: 'reset', target: 'local' });
      return { seeded, ceo, vp, coreTeam, lead };
    };

    const first = await runOnce();
    expect(first.seeded.get(first.ceo).managerId).toBeNull();
    expect(first.seeded.get(first.vp).managerId).toBe(first.seeded.get(first.ceo).id);
    expect(first.seeded.get(first.coreTeam).leadId).toBe(first.seeded.get(first.lead).id);

    // Verify DB rows match and a second reset succeeds without FK constraint violations!
    const dbTeams = await db.select().from(teams);
    expect(dbTeams[0]?.leadId).toBe(first.seeded.get(first.lead).id);

    const second = await runOnce();
    expect(second.seeded.get(second.coreTeam).leadId).toBe(first.seeded.get(first.lead).id);
  });

  it('maintains zero-drift git branch diverge & merge determinism with schema + cohort additions', async () => {
    // Base schema
    const baseOrgs = sqliteTable('orgs', {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
      slug: text('slug').notNull().unique(),
    });
    const baseUsers = sqliteTable('users', {
      id: text('id').primaryKey(),
      orgId: text('org_id')
        .notNull()
        .references(() => baseOrgs.id),
      firstName: text('first_name').notNull(),
      lastName: text('last_name').notNull(),
      email: text('email').notNull().unique(),
    });

    // Branch A adds column `tagline` to orgs + group('branch-a')
    const branchAOrgs = sqliteTable('orgs', {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
      slug: text('slug').notNull().unique(),
      tagline: text('tagline').notNull(),
    });

    // Branch B adds column `locale` to users + table `audit_logs` + group('branch-b')
    const branchBUsers = sqliteTable('users', {
      id: text('id').primaryKey(),
      orgId: text('org_id')
        .notNull()
        .references(() => baseOrgs.id),
      firstName: text('first_name').notNull(),
      lastName: text('last_name').notNull(),
      email: text('email').notNull().unique(),
      locale: text('locale').notNull(),
    });
    const auditLogs = sqliteTable('audit_logs', {
      id: text('id').primaryKey(),
      userId: text('user_id')
        .notNull()
        .references(() => branchBUsers.id),
      title: text('title').notNull(),
    });

    // Merged schema (Branch A + Branch B)
    const mergedUsers = sqliteTable('users', {
      id: text('id').primaryKey(),
      orgId: text('org_id')
        .notNull()
        .references(() => branchAOrgs.id),
      firstName: text('first_name').notNull(),
      lastName: text('last_name').notNull(),
      email: text('email').notNull().unique(),
      locale: text('locale').notNull(),
    });
    const mergedAuditLogs = sqliteTable('audit_logs', {
      id: text('id').primaryKey(),
      userId: text('user_id')
        .notNull()
        .references(() => mergedUsers.id),
      title: text('title').notNull(),
    });

    const runVariant = async (variant: 'base' | 'branchA' | 'branchB' | 'merged') => {
      const schema =
        variant === 'base'
          ? { orgs: baseOrgs, users: baseUsers }
          : variant === 'branchA'
            ? { orgs: branchAOrgs, users: baseUsers }
            : variant === 'branchB'
              ? { orgs: baseOrgs, users: branchBUsers, auditLogs }
              : { orgs: branchAOrgs, users: mergedUsers, auditLogs: mergedAuditLogs };

      const orgsColDdl =
        variant === 'branchA' || variant === 'merged' ? ', tagline TEXT NOT NULL' : '';
      const usersColDdl =
        variant === 'branchB' || variant === 'merged' ? ', locale TEXT NOT NULL' : '';
      const auditDdl =
        variant === 'branchB' || variant === 'merged'
          ? 'CREATE TABLE audit_logs (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL);'
          : '';

      const { db } = createSqliteHarness(
        `
        CREATE TABLE orgs (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE${orgsColDdl});
        CREATE TABLE users (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id), first_name TEXT NOT NULL, last_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE${usersColDdl});
        ${auditDdl}
        `,
        schema,
      );

      const thulir = createThulir({
        schema,
        referenceDate: '2025-01-01T00:00:00.000Z',
      });

      const scenario = thulir.defineScenario('app', { seed: 'merge-v1' }, (plan) => {
        const orgsTbl = schema.orgs;
        const usersTbl = schema.users;

        // Shared base cohort
        const coreOrgs = plan.addMany(orgsTbl, 2);
        plan.forEach(coreOrgs, () => {
          plan.addMany(usersTbl, 2);
        });

        // Branch B added BEFORE Branch A in merged to prove order-independence across groups!
        if (variant === 'branchB' || variant === 'merged') {
          const auditTbl = 'auditLogs' in schema ? schema.auditLogs : undefined;
          plan.group('branch-b', () => {
            const bOrgs = plan.addMany(orgsTbl, 1);
            plan.forEach(bOrgs, () => {
              const bUsers = plan.addMany(usersTbl, 2);
              if (auditTbl) {
                plan.forEach(bUsers, () => {
                  plan.add(auditTbl);
                });
              }
            });
          });
        }

        if (variant === 'branchA' || variant === 'merged') {
          plan.group('branch-a', () => {
            plan.addMany(orgsTbl, 2);
          });
        }
      });

      await thulir.runScenario(db, scenario, { mode: 'reset', target: 'local' });

      return {
        orgs: await db.select().from(schema.orgs),
        users: await db.select().from(schema.users),
        audits: 'auditLogs' in schema ? await db.select().from(schema.auditLogs) : [],
      };
    };

    const baseRes = await runVariant('base');
    const aRes = await runVariant('branchA');
    const bRes = await runVariant('branchB');
    const mergedRes = await runVariant('merged');

    // 1. All base orgs & users keep 100% identical values in Branch A, Branch B, and Merged!
    for (const baseOrg of baseRes.orgs) {
      expect(aRes.orgs.find((o) => o.id === baseOrg.id)).toMatchObject(baseOrg);
      expect(bRes.orgs.find((o) => o.id === baseOrg.id)).toMatchObject(baseOrg);
      expect(mergedRes.orgs.find((o) => o.id === baseOrg.id)).toMatchObject(baseOrg);
    }
    for (const baseUser of baseRes.users) {
      expect(aRes.users.find((u) => u.id === baseUser.id)).toMatchObject(baseUser);
      expect(bRes.users.find((u) => u.id === baseUser.id)).toMatchObject(baseUser);
      expect(mergedRes.users.find((u) => u.id === baseUser.id)).toMatchObject(baseUser);
    }

    // 2. Branch A's added orgs + taglines match Merged byte-for-byte!
    for (const aOrg of aRes.orgs) {
      expect(mergedRes.orgs.find((o) => o.id === aOrg.id)).toEqual(aOrg);
    }

    // 3. Branch B's added users + locales + audit logs match Merged byte-for-byte!
    for (const bUser of bRes.users) {
      expect(mergedRes.users.find((u) => u.id === bUser.id)).toEqual(bUser);
    }
    expect(mergedRes.audits).toEqual(bRes.audits);
  });

  it('wires composite foreign keys coherently and distributes fillRemaining child FKs without orphan auto-parents', async () => {
    const tenants = sqliteTable('tenants', {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
    });

    const tenantProducts = sqliteTable(
      'tenant_products',
      {
        id: text('id').primaryKey(),
        tenantId: text('tenant_id')
          .notNull()
          .references(() => tenants.id),
        name: text('name').notNull(),
      },
      (t) => [uniqueIndex('tenant_products_tenant_id_uidx').on(t.tenantId, t.id)],
    );

    const productVariants = sqliteTable(
      'product_variants',
      {
        id: text('id').primaryKey(),
        tenantId: text('tenant_id').notNull(),
        productId: text('product_id').notNull(),
        size: text('size').notNull(),
        mrp: integer('mrp').notNull(),
      },
      (t) => [
        foreignKey({
          columns: [t.tenantId, t.productId],
          foreignColumns: [tenantProducts.tenantId, tenantProducts.id],
        }),
      ],
    );

    const compositeDdl = `
      CREATE TABLE tenants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      );
      CREATE TABLE tenant_products (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id),
        name TEXT NOT NULL,
        UNIQUE(tenant_id, id)
      );
      CREATE TABLE product_variants (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        size TEXT NOT NULL,
        mrp INTEGER NOT NULL,
        FOREIGN KEY (tenant_id, product_id) REFERENCES tenant_products(tenant_id, id)
      );
    `;

    const compositeSchema = { tenants, tenantProducts, productVariants };

    // 1. Scoped forEach + explicit single-column companion binding on composite FK
    const { db } = createSqliteHarness(compositeDdl, compositeSchema);
    const thulir = createThulir({ schema: compositeSchema, seed: 'cfk-v1' });

    const plan = thulir.createPlan(db);
    const tList = plan.addMany(tenants, 2);
    plan.forEach(tList, () => {
      const pList = plan.addMany(tenantProducts, 2);
      plan.forEach(pList, () => {
        // Scoped inheritance binds BOTH tenantId and productId from the same product row
        plan.add(productVariants);
      });
      // Explicit binding on productId auto-binds companion tenantId from the same product row
      plan.add(productVariants, { productId: plan.pickFrom(pList) });
    });
    await plan.push({ mode: 'reset', target: 'local' });

    const seededProducts = await db.select().from(tenantProducts);
    const seededVariants = await db.select().from(productVariants);
    expect(seededProducts).toHaveLength(4);
    expect(seededVariants).toHaveLength(6);
    const productTenantById = new Map(seededProducts.map((p) => [p.id, p.tenantId]));
    for (const v of seededVariants) {
      expect(productTenantById.get(v.productId)).toBe(v.tenantId);
    }

    // 2. fillRemaining({ count: 3 }) produces exact counts (3/3/3) with ZERO extra $auto_* orphan parents!
    const fillScenario = thulir.defineScenario('fill-all', (p) => {
      p.fillRemaining({ count: 3 });
    });
    await thulir.runScenario(db, fillScenario, { mode: 'reset', target: 'local' });

    const fillTenants = await db.select().from(tenants);
    const fillProducts = await db.select().from(tenantProducts);
    const fillVariants = await db.select().from(productVariants);

    expect(fillTenants).toHaveLength(3);
    expect(fillProducts).toHaveLength(3);
    expect(fillVariants).toHaveLength(3);
    const fillProductTenantById = new Map(fillProducts.map((p) => [p.id, p.tenantId]));
    for (const v of fillVariants) {
      expect(fillProductTenantById.get(v.productId)).toBe(v.tenantId);
    }

    // 3. fillRemaining on M:N join tables with composite PK produces distinct pairs (no PK collision!)
    const eventsTbl = sqliteTable('events', {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
    });
    const attendeesTbl = sqliteTable('attendees', {
      id: text('id').primaryKey(),
      email: text('email').notNull().unique(),
    });
    const registrationsTbl = sqliteTable(
      'event_registrations',
      {
        eventId: text('event_id')
          .notNull()
          .references(() => eventsTbl.id),
        attendeeId: text('attendee_id')
          .notNull()
          .references(() => attendeesTbl.id),
      },
      (t) => [primaryKey({ columns: [t.eventId, t.attendeeId] })],
    );

    const joinDdl = `
      CREATE TABLE events (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE attendees (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE);
      CREATE TABLE event_registrations (
        event_id TEXT NOT NULL REFERENCES events(id),
        attendee_id TEXT NOT NULL REFERENCES attendees(id),
        PRIMARY KEY (event_id, attendee_id)
      );
    `;
    const joinSchema = { eventsTbl, attendeesTbl, registrationsTbl };
    const { db: joinDb } = createSqliteHarness(joinDdl, joinSchema);
    const joinThulir = createThulir({ schema: joinSchema, seed: 'join-fill-v1' });
    const joinScenario = joinThulir.defineScenario('fill-join', (p) => {
      p.fillRemaining({ count: 3 });
    });
    await joinThulir.runScenario(joinDb, joinScenario, { mode: 'reset', target: 'local' });

    const seededEvents = await joinDb.select().from(eventsTbl);
    const seededAttendees = await joinDb.select().from(attendeesTbl);
    const seededRegs = await joinDb.select().from(registrationsTbl);
    expect(seededEvents).toHaveLength(3);
    expect(seededAttendees).toHaveLength(3);
    expect(seededRegs).toHaveLength(3);
    expect(new Set(seededRegs.map((r) => `${r.eventId}:${r.attendeeId}`)).size).toBe(3);

    // 4. fillRemaining wires non-unique nullable FKs when parent table rows are available
    const teamsTbl = sqliteTable('teams', {
      id: text('id').primaryKey(),
      name: text('name').notNull(),
    });
    const membersTbl = sqliteTable('members', {
      id: text('id').primaryKey(),
      email: text('email').notNull().unique(),
    });
    const activityTbl = sqliteTable('activity_logs', {
      id: text('id').primaryKey(),
      teamId: text('team_id')
        .notNull()
        .references(() => teamsTbl.id),
      memberId: text('member_id').references(() => membersTbl.id),
    });

    const nullableFkDdl = `
      CREATE TABLE teams (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE members (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE);
      CREATE TABLE activity_logs (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL REFERENCES teams(id),
        member_id TEXT REFERENCES members(id)
      );
    `;
    const nullableFkSchema = { teamsTbl, membersTbl, activityTbl };
    const { db: nullableFkDb } = createSqliteHarness(nullableFkDdl, nullableFkSchema);
    const nullableFkThulir = createThulir({ schema: nullableFkSchema, seed: 'nullable-fk-v1' });
    const nullableFkScenario = nullableFkThulir.defineScenario('fill-nullable-fk', (p) => {
      p.fillRemaining({ count: 3 });
    });
    await nullableFkThulir.runScenario(nullableFkDb, nullableFkScenario, {
      mode: 'reset',
      target: 'local',
    });

    const seededMembers = await nullableFkDb.select().from(membersTbl);
    const seededLogs = await nullableFkDb.select().from(activityTbl);
    const memberIds = new Set(seededMembers.map((m) => m.id));
    expect(seededLogs).toHaveLength(3);
    expect(seededLogs.every((l) => l.memberId !== null && memberIds.has(l.memberId))).toBe(true);

    // 5. addMany on 1:1 unique-FK and self-join composite-PK tables synthesizes distinct auto-parents without collisions
    const accountsTbl = sqliteTable('accounts', {
      id: text('id').primaryKey(),
      email: text('email').notNull().unique(),
    });
    const settingsTbl = sqliteTable('account_settings', {
      accountId: text('account_id')
        .primaryKey()
        .references(() => accountsTbl.id),
      darkmode: integer('darkmode').notNull(),
    });
    const blocksTbl = sqliteTable(
      'account_blocks',
      {
        blockerId: text('blocker_id')
          .notNull()
          .references(() => accountsTbl.id),
        blockedId: text('blocked_id')
          .notNull()
          .references(() => accountsTbl.id),
      },
      (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] })],
    );

    const uniqueAutoDdl = `
      CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE);
      CREATE TABLE account_settings (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id),
        darkmode INTEGER NOT NULL
      );
      CREATE TABLE account_blocks (
        blocker_id TEXT NOT NULL REFERENCES accounts(id),
        blocked_id TEXT NOT NULL REFERENCES accounts(id),
        PRIMARY KEY (blocker_id, blocked_id),
        CHECK (blocker_id <> blocked_id)
      );
    `;
    const uniqueAutoSchema = { accountsTbl, settingsTbl, blocksTbl };
    const { db: uniqueAutoDb } = createSqliteHarness(uniqueAutoDdl, uniqueAutoSchema);
    const uniqueAutoThulir = createThulir({ schema: uniqueAutoSchema, seed: 'unique-auto-v1' });

    const settingsOnly = uniqueAutoThulir.defineScenario('settings-only', (p) => {
      p.addMany(settingsTbl, 3);
    });
    await uniqueAutoThulir.runScenario(uniqueAutoDb, settingsOnly, {
      mode: 'reset',
      target: 'local',
    });
    expect(await uniqueAutoDb.select().from(settingsTbl)).toHaveLength(3);
    expect(await uniqueAutoDb.select().from(accountsTbl)).toHaveLength(3);

    const blocksOnly = uniqueAutoThulir.defineScenario('blocks-only', (p) => {
      p.addMany(blocksTbl, 2);
    });
    await uniqueAutoThulir.runScenario(uniqueAutoDb, blocksOnly, {
      mode: 'reset',
      target: 'local',
    });
    const seededBlocks = await uniqueAutoDb.select().from(blocksTbl);
    expect(seededBlocks).toHaveLength(2);
    expect(seededBlocks.every((b) => b.blockerId !== b.blockedId)).toBe(true);
  });
});
