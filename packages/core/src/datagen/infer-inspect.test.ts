import { en, Faker } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';
import { defineDataset } from '../factory/dataset.ts';
import type { ColumnMatcher } from '../factory/matcher.ts';
import { createFactoryRegistry } from '../factory/types.ts';
import type { ColumnMeta, SchemaMeta, TableMeta } from '../schema/types.ts';
import { createCellFaker, DEFAULT_REFERENCE_DATE } from '../seed/prng.ts';
import { normalizeIdentifierTokens, resolveBuiltinRule } from './infer.ts';
import { inspectSchema } from './inspect.ts';

function col(overrides: Partial<ColumnMeta> & { name: string }): ColumnMeta {
  return {
    propertyName: overrides.propertyName ?? overrides.name,
    dataType: { kind: 'string' },
    nullable: false,
    primaryKey: false,
    unique: false,
    hasDefault: false,
    autoIncrement: false,
    ...overrides,
  };
}

function makeTable(name: string, columns: readonly ColumnMeta[]): TableMeta {
  return {
    name,
    columns,
    primaryKey: columns.filter((c) => c.primaryKey).map((c) => c.name),
    uniqueConstraints: [],
    compositeForeignKeys: [],
  };
}

describe('normalizeIdentifierTokens', () => {
  it('splits camelCase, snake_case, and acronyms consistently', () => {
    expect(normalizeIdentifierTokens('firstName')).toEqual(['first', 'name']);
    expect(normalizeIdentifierTokens('first_name')).toEqual(['first', 'name']);
    expect(normalizeIdentifierTokens('avatarURL')).toEqual(['avatar', 'url']);
    expect(normalizeIdentifierTokens('orgId')).toEqual(['org', 'id']);
  });
});

describe('resolveBuiltinRule coherent row heuristics', () => {
  const now = new Date(DEFAULT_REFERENCE_DATE.getTime());
  const faker = createCellFaker(42, now);

  it('chooses table-aware names for organizations, users, and products', () => {
    const orgName = col({ name: 'name' });
    const userName = col({ name: 'name' });
    const productName = col({ name: 'name' });
    const orgs = makeTable('organizations', [orgName]);
    const users = makeTable('users', [userName]);
    const products = makeTable('products', [productName]);

    expect(resolveBuiltinRule(orgs, orgName).reason).toContain('company name');
    expect(resolveBuiltinRule(users, userName).reason).toContain('person full name');
    expect(resolveBuiltinRule(products, productName).reason).toContain('product name');
  });

  it('derives fullName, email, username, and slug coherently from sibling columns and salts collisions', () => {
    const fullNameCol = col({ name: 'full_name', propertyName: 'fullName' });
    const emailCol = col({
      name: 'email',
      unique: true,
      dataType: { kind: 'string', maxLength: 32 },
    });
    const users = makeTable('users', [
      col({ name: 'first_name', propertyName: 'firstName' }),
      col({ name: 'last_name', propertyName: 'lastName' }),
      fullNameCol,
      emailCol,
      col({ name: 'username', unique: true }),
    ]);

    const row = { firstName: 'Ada', lastName: 'Lovelace' };

    const fullName = resolveBuiltinRule(users, fullNameCol).generate({
      faker,
      now,
      row,
      table: users,
      column: fullNameCol,
      attempt: 0,
    });
    expect(fullName).toBe('Ada Lovelace');

    const email0 = resolveBuiltinRule(users, emailCol).generate({
      faker: createCellFaker(7, now),
      now,
      row,
      table: users,
      column: emailCol,
      attempt: 0,
    }) as string;
    const email1 = resolveBuiltinRule(users, emailCol).generate({
      faker: createCellFaker(7, now),
      now,
      row,
      table: users,
      column: emailCol,
      attempt: 1,
    }) as string;

    expect(email0).toMatch(/^ada\.lovelace@/);
    expect(email1).toContain('.1@');
    expect(email1.length).toBeLessThanOrEqual(32);
    expect(email1).not.toBe(email0);

    const slugCol = col({
      name: 'slug',
      unique: true,
      dataType: { kind: 'string', maxLength: 16 },
    });
    const posts = makeTable('posts', [col({ name: 'title' }), slugCol]);
    const slug0 = resolveBuiltinRule(posts, slugCol).generate({
      faker,
      now,
      row: { title: 'Hello World Guide!' },
      table: posts,
      column: slugCol,
      attempt: 0,
    });
    const slug2 = resolveBuiltinRule(posts, slugCol).generate({
      faker,
      now,
      row: { title: 'Hello World Guide!' },
      table: posts,
      column: slugCol,
      attempt: 2,
    }) as string;

    expect(slug0).toBe('hello-world-guid');
    expect(slug2).toBe('hello-world-gu-2');
    expect(slug2.length).toBeLessThanOrEqual(16);
  });

  it('keeps temporal ranges and lifecycle status timestamps coherent', () => {
    const updatedAtCol = col({
      name: 'updated_at',
      propertyName: 'updatedAt',
      dataType: { kind: 'datetime' },
    });
    const endsAtCol = col({
      name: 'ends_at',
      propertyName: 'endsAt',
      dataType: { kind: 'datetime' },
    });
    const endDateCol = col({
      name: 'end_date',
      propertyName: 'endDate',
      dataType: { kind: 'date' },
    });
    const completedAtCol = col({
      name: 'completed_at',
      propertyName: 'completedAt',
      dataType: { kind: 'datetime' },
      nullable: true,
    });

    const events = makeTable('events', [
      col({ name: 'created_at', propertyName: 'createdAt', dataType: { kind: 'datetime' } }),
      updatedAtCol,
      col({ name: 'starts_at', propertyName: 'startsAt', dataType: { kind: 'datetime' } }),
      endsAtCol,
      col({ name: 'start_date', propertyName: 'startDate', dataType: { kind: 'date' } }),
      endDateCol,
      col({
        name: 'status',
        dataType: { kind: 'enum', variants: ['pending', 'completed'] },
      }),
      completedAtCol,
    ]);

    const createdAt = new Date('2024-06-01T10:00:00.000Z');
    const startsAt = new Date('2024-07-01T10:00:00.000Z');

    const updatedAt = resolveBuiltinRule(events, updatedAtCol).generate({
      faker,
      now,
      row: { createdAt },
      table: events,
      column: updatedAtCol,
      attempt: 0,
    }) as Date;
    expect(updatedAt.getTime()).toBeGreaterThanOrEqual(createdAt.getTime());

    const endsAt = resolveBuiltinRule(events, endsAtCol).generate({
      faker,
      now,
      row: { startsAt },
      table: events,
      column: endsAtCol,
      attempt: 0,
    }) as Date;
    expect(endsAt.getTime()).toBeGreaterThan(startsAt.getTime());

    const endDate = resolveBuiltinRule(events, endDateCol).generate({
      faker,
      now,
      row: { startDate: '2024-07-01' },
      table: events,
      column: endDateCol,
      attempt: 0,
    }) as string;
    expect(endDate > '2024-07-01').toBe(true);

    const completedPending = resolveBuiltinRule(events, completedAtCol).generate({
      faker,
      now,
      row: { status: 'pending', createdAt },
      table: events,
      column: completedAtCol,
      attempt: 0,
    });
    expect(completedPending).toBeNull();

    const completedDone = resolveBuiltinRule(events, completedAtCol).generate({
      faker,
      now,
      row: { status: 'completed', createdAt },
      table: events,
      column: completedAtCol,
      attempt: 0,
    }) as Date;
    expect(completedDone).toBeInstanceOf(Date);
    expect(completedDone.getTime()).toBeGreaterThanOrEqual(createdAt.getTime());
  });

  it('matches prefixed compound columns and prefixed status lifecycle coherence', () => {
    const createdAt = new Date('2025-02-01T00:00:00.000Z');
    const approvedAtCol = col({
      name: 'approved_at',
      propertyName: 'approvedAt',
      dataType: { kind: 'datetime' },
      nullable: true,
    });
    const leaderPhoneCol = col({ name: 'leader_phone', propertyName: 'leaderPhone' });
    const billingEmailCol = col({ name: 'billing_email', propertyName: 'billingEmail' });
    const screenshotUrlCol = col({
      name: 'payment_screenshot_url',
      propertyName: 'paymentScreenshotUrl',
    });
    const txnIdCol = col({
      name: 'payment_transaction_id',
      propertyName: 'paymentTransactionId',
    });
    const leaderCollegeCol = col({ name: 'leader_college', propertyName: 'leaderCollege' });
    const leaderDeptCol = col({ name: 'leader_department', propertyName: 'leaderDepartment' });
    const leaderYearCol = col({
      name: 'leader_year',
      propertyName: 'leaderYear',
      dataType: { kind: 'integer', bytes: 4 },
    });

    const teams = makeTable('team', [
      col({ name: 'name' }),
      col({
        name: 'payment_status',
        propertyName: 'paymentStatus',
        dataType: { kind: 'enum', variants: ['pending', 'approved', 'rejected'] },
      }),
      approvedAtCol,
      col({ name: 'created_at', propertyName: 'createdAt', dataType: { kind: 'datetime' } }),
      leaderPhoneCol,
      billingEmailCol,
      screenshotUrlCol,
      txnIdCol,
      leaderCollegeCol,
      leaderDeptCol,
      leaderYearCol,
    ]);

    const approvedRule = resolveBuiltinRule(teams, approvedAtCol);
    expect(approvedRule.confidence).toBe('high');
    expect(approvedRule.reason).toContain('row.paymentStatus');
    expect(
      approvedRule.generate({
        faker,
        now,
        row: { paymentStatus: 'rejected', createdAt },
        table: teams,
        column: approvedAtCol,
        attempt: 0,
      }),
    ).toBeNull();

    const approvedDate = approvedRule.generate({
      faker,
      now,
      row: { paymentStatus: 'approved', createdAt },
      table: teams,
      column: approvedAtCol,
      attempt: 0,
    }) as Date;
    expect(approvedDate).toBeInstanceOf(Date);
    expect(approvedDate.getTime()).toBeGreaterThanOrEqual(createdAt.getTime());

    expect(resolveBuiltinRule(teams, leaderPhoneCol)).toMatchObject({
      confidence: 'high',
      reason: 'phone number',
    });
    expect(resolveBuiltinRule(teams, billingEmailCol)).toMatchObject({
      confidence: 'high',
      reason: 'email address',
    });

    const screenshotVal = resolveBuiltinRule(teams, screenshotUrlCol).generate({
      faker,
      now,
      row: {},
      table: teams,
      column: screenshotUrlCol,
      attempt: 0,
    }) as string;
    expect(screenshotVal).toMatch(/^https?:\/\//);

    const txnVal = resolveBuiltinRule(teams, txnIdCol).generate({
      faker,
      now,
      row: {},
      table: teams,
      column: txnIdCol,
      attempt: 0,
    }) as string;
    expect(txnVal).toMatch(/^TXN-[A-Z0-9]{12}$/);

    expect(resolveBuiltinRule(teams, leaderCollegeCol).confidence).toBe('high');
    expect(resolveBuiltinRule(teams, leaderDeptCol).confidence).toBe('high');

    const yearVal = resolveBuiltinRule(teams, leaderYearCol).generate({
      faker,
      now,
      row: {},
      table: teams,
      column: leaderYearCol,
      attempt: 0,
    }) as number;
    expect(yearVal).toBeGreaterThanOrEqual(1);
    expect(yearVal).toBeLessThanOrEqual(4);
  });

  it('writes titles that fit the table, with few repeats', () => {
    const title = col({ name: 'title' });
    const sample = (tableName: string, count: number) => {
      const table = makeTable(tableName, [title]);
      const rule = resolveBuiltinRule(table, title);
      const seeded = new Faker({ locale: en });
      seeded.seed(1);
      const context = {
        faker: seeded,
        now: new Date(0),
        row: {},
        table,
        column: title,
        attempt: 0,
      };
      return {
        reason: rule.reason,
        values: Array.from({ length: count }, () => rule.generate(context) as string),
      };
    };

    for (const [table, kind] of [
      ['blog_posts', 'article'],
      ['articles', 'article'],
      ['tasks', 'task'],
      ['support_tickets', 'task'],
    ] as const) {
      const { reason, values } = sample(table, 100);
      expect(reason).toBe(`table-aware ${kind} title (${table})`);
      expect(new Set(values).size).toBeGreaterThanOrEqual(95);
    }
    expect(sample('tasks', 1).values[0]).toMatch(/^[A-Z][a-z]+( up)? the /);
    for (const table of ['job_posts', 'films']) {
      expect(sample(table, 1).reason).toBe('short title');
    }
  });

  it('recognises student columns only beside a college with the same prefix', () => {
    const integer = { kind: 'integer', bytes: 4 } as const;
    const reasons = (...columns: ReturnType<typeof col>[]) => {
      const table = makeTable('people', columns);
      return Object.fromEntries(columns.map((c) => [c.name, resolveBuiltinRule(table, c).reason]));
    };
    const year = col({ name: 'year', dataType: integer });
    const department = col({ name: 'department' });
    const college = col({ name: 'college' });

    expect(reasons(college, department, year)).toMatchObject({
      department: 'academic department',
      year: 'year of study (1-4)',
    });
    // An employee, a CV entry whose year is the graduation year, and a graduation year by name
    expect(reasons(department, year)).toMatchObject({
      department: 'department name',
      year: 'calendar / cohort year',
    });
    expect(reasons(college, col({ name: 'degree' }), year)).toMatchObject({
      year: 'calendar / cohort year',
    });
    expect(
      reasons(college, department, col({ name: 'graduation_year', dataType: integer })),
    ).toMatchObject({ graduation_year: 'calendar / cohort year' });
  });

  it('infers common web and auth library columns (tokens, userAgent, image, expiry, flags)', () => {
    const createdAt = new Date('2025-03-01T00:00:00.000Z');
    const userImageCol = col({ name: 'image' });
    const emailVerifiedCol = col({
      name: 'email_verified',
      propertyName: 'emailVerified',
      dataType: { kind: 'boolean' },
    });
    const isDeletedCol = col({
      name: 'is_deleted',
      propertyName: 'isDeleted',
      dataType: { kind: 'boolean' },
    });
    const opaqueBoolCol = col({
      name: 'flag_x',
      propertyName: 'flagX',
      dataType: { kind: 'boolean' },
    });
    const users = makeTable('user', [userImageCol, emailVerifiedCol, isDeletedCol, opaqueBoolCol]);

    const avatarRule = resolveBuiltinRule(users, userImageCol);
    expect(avatarRule.confidence).toBe('high');
    expect(avatarRule.reason).toBe('avatar URL');
    expect(
      avatarRule.generate({
        faker,
        now,
        row: {},
        table: users,
        column: userImageCol,
        attempt: 0,
      }),
    ).toMatch(/^https?:\/\//);

    expect(resolveBuiltinRule(users, emailVerifiedCol).confidence).toBe('high');
    expect(
      resolveBuiltinRule(users, isDeletedCol).generate({
        faker,
        now,
        row: {},
        table: users,
        column: isDeletedCol,
        attempt: 0,
      }),
    ).toBe(false);
    expect(resolveBuiltinRule(users, opaqueBoolCol).confidence).toBe('low');

    const tokenCol = col({ name: 'token', unique: true });
    const uaCol = col({ name: 'user_agent', propertyName: 'userAgent' });
    const session = makeTable('session', [tokenCol, uaCol]);

    const tokenVal = resolveBuiltinRule(session, tokenCol).generate({
      faker,
      now,
      row: {},
      table: session,
      column: tokenCol,
      attempt: 0,
    }) as string;
    expect(tokenVal).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(resolveBuiltinRule(session, uaCol).reason).toBe('HTTP User-Agent string');

    const accessTokenCol = col({ name: 'access_token', propertyName: 'accessToken' });
    const accessExpCol = col({
      name: 'access_token_expires_at',
      propertyName: 'accessTokenExpiresAt',
      dataType: { kind: 'datetime' },
      nullable: true,
    });
    const providerIdCol = col({ name: 'provider_id', propertyName: 'providerId' });
    const accountIdCol = col({ name: 'account_id', propertyName: 'accountId' });
    const issuerCol = col({ name: 'issuer' });
    const scopeCol = col({ name: 'scope' });
    const passwordCol = col({ name: 'password' });
    const account = makeTable('account', [
      col({ name: 'created_at', propertyName: 'createdAt', dataType: { kind: 'datetime' } }),
      accessTokenCol,
      accessExpCol,
      providerIdCol,
      accountIdCol,
      issuerCol,
      scopeCol,
      passwordCol,
    ]);

    expect(resolveBuiltinRule(account, accessTokenCol).confidence).toBe('high');
    const accessExpVal = resolveBuiltinRule(account, accessExpCol).generate({
      faker,
      now,
      row: { createdAt },
      table: account,
      column: accessExpCol,
      attempt: 0,
    }) as Date;
    expect(accessExpVal.getTime()).toBeGreaterThan(createdAt.getTime());

    expect(['google', 'github', 'credential']).toContain(
      resolveBuiltinRule(account, providerIdCol).generate({
        faker,
        now,
        row: {},
        table: account,
        column: providerIdCol,
        attempt: 0,
      }),
    );
    expect(
      resolveBuiltinRule(account, accountIdCol).generate({
        faker,
        now,
        row: {},
        table: account,
        column: accountIdCol,
        attempt: 0,
      }),
    ).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(
      resolveBuiltinRule(account, issuerCol).generate({
        faker,
        now,
        row: {},
        table: account,
        column: issuerCol,
        attempt: 0,
      }),
    ).toMatch(/^https:\/\//);
    expect(
      resolveBuiltinRule(account, scopeCol).generate({
        faker,
        now,
        row: {},
        table: account,
        column: scopeCol,
        attempt: 0,
      }),
    ).toBe('openid profile email');
    expect(
      resolveBuiltinRule(account, passwordCol).generate({
        faker,
        now,
        row: {},
        table: account,
        column: passwordCol,
        attempt: 0,
      }),
    ).toMatch(/^[a-f0-9]{16}:[a-f0-9]{48}$/);

    const verifIdCol = col({ name: 'identifier' });
    const verifValCol = col({ name: 'value' });
    const verification = makeTable('verification', [verifIdCol, verifValCol]);
    expect(resolveBuiltinRule(verification, verifIdCol).confidence).toBe('high');
    expect(resolveBuiltinRule(verification, verifValCol).confidence).toBe('high');
  });

  it('infers realistic numeric heuristics for ratings, ports, prices, and coordinates', () => {
    const ratingCol = col({ name: 'rating', dataType: { kind: 'decimal', scale: 1 } });
    const portCol = col({ name: 'port', dataType: { kind: 'integer', bytes: 4 } });
    const latCol = col({ name: 'latitude', dataType: { kind: 'decimal', scale: 6 } });
    const lngCol = col({ name: 'longitude', dataType: { kind: 'decimal', scale: 6 } });
    const priceCentsCol = col({
      name: 'unit_price_cents',
      propertyName: 'unitPriceCents',
      dataType: { kind: 'integer', bytes: 4 },
    });
    const table = makeTable('listings', [ratingCol, portCol, latCol, lngCol, priceCentsCol]);

    const rating = resolveBuiltinRule(table, ratingCol).generate({
      faker,
      now,
      row: {},
      table,
      column: ratingCol,
      attempt: 0,
    }) as number;
    expect(rating).toBeGreaterThanOrEqual(1);
    expect(rating).toBeLessThanOrEqual(5);

    const port = resolveBuiltinRule(table, portCol).generate({
      faker,
      now,
      row: {},
      table,
      column: portCol,
      attempt: 0,
    }) as number;
    expect(port).toBeGreaterThanOrEqual(1024);
    expect(port).toBeLessThanOrEqual(65_535);

    const lat = resolveBuiltinRule(table, latCol).generate({
      faker,
      now,
      row: {},
      table,
      column: latCol,
      attempt: 0,
    }) as number;
    expect(lat).toBeGreaterThanOrEqual(-90);
    expect(lat).toBeLessThanOrEqual(90);

    const lng = resolveBuiltinRule(table, lngCol).generate({
      faker,
      now,
      row: {},
      table,
      column: lngCol,
      attempt: 0,
    }) as number;
    expect(lng).toBeGreaterThanOrEqual(-180);
    expect(lng).toBeLessThanOrEqual(180);

    const priceCents = resolveBuiltinRule(table, priceCentsCol).generate({
      faker,
      now,
      row: {},
      table,
      column: priceCentsCol,
      attempt: 0,
    }) as number;
    expect(priceCents).toBeGreaterThanOrEqual(100);
    expect(priceCents).toBeLessThanOrEqual(50_000);
  });

  it('infers ISO-8601 text temporal columns, generic *_at, integer booleans, composite FKs, and commerce columns', () => {
    const createdAt = '2025-04-01T10:00:00.000Z';
    const createdAtCol = col({ name: 'created_at', propertyName: 'createdAt' });
    const updatedAtCol = col({ name: 'updated_at', propertyName: 'updatedAt' });
    const deletedAtCol = col({ name: 'deleted_at', propertyName: 'deletedAt', nullable: true });
    const packedAtCol = col({ name: 'packed_at', propertyName: 'packedAt' });
    const orderDateCol = col({ name: 'order_date', propertyName: 'orderDate' });
    const timeCol = col({ name: 'time' });
    const enabledIntCol = col({ name: 'enabled', dataType: { kind: 'integer', bytes: 4 } });
    const deletedIntCol = col({
      name: 'is_deleted',
      propertyName: 'isDeleted',
      dataType: { kind: 'integer', bytes: 4 },
    });
    const hasGiftIntCol = col({
      name: 'has_gift',
      propertyName: 'hasGift',
      dataType: { kind: 'integer', bytes: 4 },
    });
    const customerNameCol = col({ name: 'customer_name', propertyName: 'customerName' });
    const productNameCol = col({ name: 'product_name', propertyName: 'productName' });
    const mrpCol = col({ name: 'mrp', dataType: { kind: 'integer', bytes: 4 } });
    const skuIdCol = col({ name: 'sku_id', propertyName: 'skuId' });
    const sizeCol = col({ name: 'size' });
    const invoiceNoCol = col({ name: 'invoice_no', propertyName: 'invoiceNo' });
    const createdByCol = col({ name: 'created_by', propertyName: 'createdBy' });
    const maxProductsCol = col({
      name: 'max_products',
      propertyName: 'maxProducts',
      dataType: { kind: 'integer', bytes: 4 },
    });
    const detailsVersionCol = col({
      name: 'details_version',
      propertyName: 'detailsVersion',
      dataType: { kind: 'integer', bytes: 4 },
    });
    const tenantIdCol = col({ name: 'tenant_id', propertyName: 'tenantId' });
    const productIdCol = col({ name: 'product_id', propertyName: 'productId' });

    const table: TableMeta = {
      name: 'order_items',
      columns: [
        createdAtCol,
        updatedAtCol,
        deletedAtCol,
        packedAtCol,
        orderDateCol,
        timeCol,
        enabledIntCol,
        deletedIntCol,
        hasGiftIntCol,
        customerNameCol,
        productNameCol,
        mrpCol,
        skuIdCol,
        sizeCol,
        invoiceNoCol,
        createdByCol,
        maxProductsCol,
        detailsVersionCol,
        tenantIdCol,
        productIdCol,
      ],
      compositeForeignKeys: [
        {
          columns: ['tenant_id', 'product_id'],
          targetTable: 'products',
          targetColumns: ['tenant_id', 'id'],
        },
      ],
    };

    // ISO-8601 text temporal heuristics
    const isoCreated = resolveBuiltinRule(table, createdAtCol).generate({
      faker,
      now,
      row: {},
      table,
      column: createdAtCol,
      attempt: 0,
    }) as string;
    expect(isoCreated).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const isoUpdated = resolveBuiltinRule(table, updatedAtCol).generate({
      faker,
      now,
      row: { createdAt },
      table,
      column: updatedAtCol,
      attempt: 0,
    }) as string;
    expect(isoUpdated >= createdAt).toBe(true);

    expect(
      resolveBuiltinRule(table, deletedAtCol).generate({
        faker,
        now,
        row: {},
        table,
        column: deletedAtCol,
        attempt: 0,
      }),
    ).toBeNull();

    const isoPacked = resolveBuiltinRule(table, packedAtCol).generate({
      faker,
      now,
      row: { createdAt },
      table,
      column: packedAtCol,
      attempt: 0,
    }) as string;
    expect(isoPacked).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(isoPacked >= createdAt).toBe(true);

    const isoDate = resolveBuiltinRule(table, orderDateCol).generate({
      faker,
      now,
      row: {},
      table,
      column: orderDateCol,
      attempt: 0,
    }) as string;
    expect(isoDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const isoTime = resolveBuiltinRule(table, timeCol).generate({
      faker,
      now,
      row: {},
      table,
      column: timeCol,
      attempt: 0,
    }) as string;
    expect(isoTime).toMatch(/^\d{2}:\d{2}:\d{2}$/);

    // Integer boolean flags (0/1)
    expect([0, 1]).toContain(
      resolveBuiltinRule(table, enabledIntCol).generate({
        faker,
        now,
        row: {},
        table,
        column: enabledIntCol,
        attempt: 0,
      }),
    );
    expect([0, 1]).toContain(
      resolveBuiltinRule(table, hasGiftIntCol).generate({
        faker,
        now,
        row: {},
        table,
        column: hasGiftIntCol,
        attempt: 0,
      }),
    );
    expect(
      resolveBuiltinRule(table, deletedIntCol).generate({
        faker,
        now,
        row: {},
        table,
        column: deletedIntCol,
        attempt: 0,
      }),
    ).toBe(0);

    // Composite FK recognition
    expect(resolveBuiltinRule(table, tenantIdCol)).toMatchObject({
      source: 'foreign_key',
      confidence: 'high',
      reason: 'composite FK -> products.tenant_id',
    });
    expect(resolveBuiltinRule(table, productIdCol)).toMatchObject({
      source: 'foreign_key',
      confidence: 'high',
      reason: 'composite FK -> products.id',
    });

    // Commerce & ops heuristics
    expect(resolveBuiltinRule(table, customerNameCol).reason).toBe('person full name');
    expect(resolveBuiltinRule(table, productNameCol).reason).toBe('product name');
    expect(resolveBuiltinRule(table, mrpCol).reason).toBe('monetary amount');
    expect(
      resolveBuiltinRule(table, skuIdCol).generate({
        faker,
        now,
        row: {},
        table,
        column: skuIdCol,
        attempt: 0,
      }),
    ).toMatch(/^SKU-[A-Z0-9]{8}$/);
    expect(['XS', 'S', 'M', 'L', 'XL', 'XXL']).toContain(
      resolveBuiltinRule(table, sizeCol).generate({
        faker,
        now,
        row: {},
        table,
        column: sizeCol,
        attempt: 0,
      }),
    );
    expect(
      resolveBuiltinRule(table, invoiceNoCol).generate({
        faker,
        now,
        row: {},
        table,
        column: invoiceNoCol,
        attempt: 0,
      }),
    ).toMatch(/^TXN-[A-Z0-9]{12}$/);
    expect(
      resolveBuiltinRule(table, createdByCol).generate({
        faker,
        now,
        row: {},
        table,
        column: createdByCol,
        attempt: 0,
      }),
    ).toContain('@');
    expect(resolveBuiltinRule(table, maxProductsCol).confidence).toBe('high');
    expect(resolveBuiltinRule(table, detailsVersionCol).confidence).toBe('high');
  });

  it('formats decimal columns as strings when asString is set and infers object keys, refs, copies, and arrays', () => {
    const grandTotalCol = col({
      name: 'grand_total',
      propertyName: 'grandTotal',
      dataType: { kind: 'decimal', precision: 12, scale: 2, asString: true },
    });
    const rawDecimalCol = col({
      name: 'factor',
      dataType: { kind: 'decimal', precision: 8, scale: 3, asString: true },
    });
    const fileKeyCol = col({ name: 'file_key', propertyName: 'fileKey' });
    const gatewayRefCol = col({ name: 'payment_gateway_ref', propertyName: 'paymentGatewayRef' });
    const copiesCol = col({ name: 'copies', dataType: { kind: 'integer', bytes: 4 } });
    const fcmTokensCol = col({
      name: 'fcm_tokens',
      propertyName: 'fcmTokens',
      dataType: { kind: 'array', element: { kind: 'string' } },
    });
    const tagsCol = col({
      name: 'tags',
      dataType: { kind: 'array', element: { kind: 'string' } },
    });
    const table = makeTable('documents', [
      grandTotalCol,
      rawDecimalCol,
      fileKeyCol,
      gatewayRefCol,
      copiesCol,
      fcmTokensCol,
      tagsCol,
    ]);

    const grandTotal = resolveBuiltinRule(table, grandTotalCol).generate({
      faker,
      now,
      row: {},
      table,
      column: grandTotalCol,
      attempt: 0,
    });
    expect(typeof grandTotal).toBe('string');
    expect(grandTotal).toMatch(/^\d+\.\d{2}$/);

    const rawDec = resolveBuiltinRule(table, rawDecimalCol).generate({
      faker,
      now,
      row: {},
      table,
      column: rawDecimalCol,
      attempt: 0,
    });
    expect(typeof rawDec).toBe('string');
    expect(rawDec).toMatch(/^\d+\.\d{3}$/);

    expect(
      resolveBuiltinRule(table, fileKeyCol).generate({
        faker,
        now,
        row: {},
        table,
        column: fileKeyCol,
        attempt: 0,
      }),
    ).toMatch(/^uploads\/[0-9a-f-]+\.(pdf|png|jpg)$/);

    expect(
      resolveBuiltinRule(table, gatewayRefCol).generate({
        faker,
        now,
        row: {},
        table,
        column: gatewayRefCol,
        attempt: 0,
      }),
    ).toMatch(/^REF-[A-Z0-9]{12}$/);

    const copies = resolveBuiltinRule(table, copiesCol).generate({
      faker,
      now,
      row: {},
      table,
      column: copiesCol,
      attempt: 0,
    }) as number;
    expect(copies).toBeGreaterThanOrEqual(1);
    expect(copies).toBeLessThanOrEqual(50);

    const fcmTokens = resolveBuiltinRule(table, fcmTokensCol).generate({
      faker,
      now,
      row: {},
      table,
      column: fcmTokensCol,
      attempt: 0,
    }) as string[];
    expect(Array.isArray(fcmTokens)).toBe(true);
    expect(fcmTokens[0]).toMatch(/^[A-Za-z0-9]{32}$/);

    const tags = resolveBuiltinRule(table, tagsCol).generate({
      faker,
      now,
      row: {},
      table,
      column: tagsCol,
      attempt: 0,
    }) as string[];
    expect(tags).toHaveLength(2);

    const eventNameCol = col({ name: 'name' });
    const venueCol = col({ name: 'venue' });
    const eventsTable = makeTable('events', [eventNameCol, venueCol]);
    expect(resolveBuiltinRule(eventsTable, eventNameCol)).toMatchObject({
      confidence: 'high',
      reason: 'table-aware project name (events)',
    });
    expect(resolveBuiltinRule(eventsTable, venueCol)).toMatchObject({
      confidence: 'high',
      reason: 'venue / location name',
    });

    const screenshotCol = col({ name: 'payment_screenshot', propertyName: 'paymentScreenshot' });
    const usersTable = makeTable('users', [screenshotCol]);
    expect(resolveBuiltinRule(usersTable, screenshotCol)).toMatchObject({
      confidence: 'high',
      reason: 'image URL',
    });
    expect(
      resolveBuiltinRule(usersTable, screenshotCol).generate({
        faker,
        now,
        row: {},
        table: usersTable,
        column: screenshotCol,
        attempt: 0,
      }),
    ).toMatch(/^https?:\/\//);
  });
});

describe('inspectSchema', () => {
  it('follows factory -> matcher -> dataset -> builtin precedence and flags ambiguous domain columns as low confidence', () => {
    const organizations = makeTable('organizations', [
      col({ name: 'id', primaryKey: true }),
      col({ name: 'name' }),
      col({ name: 'city' }),
      col({ name: 'price_cents', propertyName: 'priceCents', dataType: { kind: 'integer' } }),
      col({ name: 'gstin' }),
      col({ name: 'code' }),
    ]);

    const schema: SchemaMeta = {
      dialect: 'sqlite',
      tables: new Map([['organizations', organizations]]),
    };

    const factories = createFactoryRegistry([
      {
        tableName: 'organizations',
        columns: { name: 'Acme' },
        traits: {},
        activeTraits: [],
      },
    ]);

    const matchers: ColumnMatcher[] = [
      { match: /Cents$/, generate: () => 1000, name: 'money-cents' },
    ];

    const datasets = [
      defineDataset({
        name: 'org-geo',
        fields: { city: 'city' },
        records: [{ city: 'Chennai' }],
      }),
    ];

    const report = inspectSchema(schema, { factories, matchers, datasets });

    expect(report.totalColumns).toBe(6);
    expect(report.highConfidenceCount).toBe(4);
    expect(report.lowConfidenceCount).toBe(2);

    const firstTable = report.tables[0];
    expect(firstTable).toBeDefined();
    const byCol = new Map((firstTable?.columns ?? []).map((c) => [c.column, c]));
    expect(byCol.get('id')?.source).toBe('heuristic');
    expect(byCol.get('name')?.source).toBe('factory');
    expect(byCol.get('priceCents')?.source).toBe('matcher');
    expect(byCol.get('city')?.source).toBe('dataset');
    expect(byCol.get('gstin')).toMatchObject({ source: 'sql_fallback', confidence: 'low' });
    expect(byCol.get('code')).toMatchObject({ source: 'heuristic', confidence: 'low' });
    expect(report.lowConfidenceColumns.map((c) => c.column)).toEqual(['gstin', 'code']);
  });

  it('infers SaaS columns (plan_name, role, subscription_status, invitations.status, Stripe IDs, timestamp) and literal SQL string defaults', () => {
    const planCol = col({ name: 'plan_name', propertyName: 'planName' });
    const subStatusCol = col({ name: 'subscription_status', propertyName: 'subscriptionStatus' });
    const cusCol = col({ name: 'stripe_customer_id', propertyName: 'stripeCustomerId' });
    const subCol = col({ name: 'stripe_subscription_id', propertyName: 'stripeSubscriptionId' });
    const prodCol = col({ name: 'stripe_product_id', propertyName: 'stripeProductId' });
    const themeCol = col({ name: 'theme', hasDefault: true, defaultValue: 'light' });
    const teamsTable = makeTable('teams', [
      col({ name: 'id', dataType: { kind: 'integer' }, primaryKey: true, autoIncrement: true }),
      planCol,
      subStatusCol,
      cusCol,
      subCol,
      prodCol,
      themeCol,
    ]);

    const roleCol = col({ name: 'role' });
    const invStatusCol = col({ name: 'status', hasDefault: true, defaultValue: 'pending' });
    const invitationsTable = makeTable('invitations', [
      col({ name: 'id', dataType: { kind: 'integer' }, primaryKey: true, autoIncrement: true }),
      roleCol,
      invStatusCol,
    ]);

    const tsCol = col({ name: 'timestamp', dataType: { kind: 'datetime' } });
    const logsTable = makeTable('activity_logs', [
      col({ name: 'id', dataType: { kind: 'integer' }, primaryKey: true, autoIncrement: true }),
      tsCol,
    ]);

    const schema: SchemaMeta = {
      tables: new Map([
        ['teams', teamsTable],
        ['invitations', invitationsTable],
        ['activity_logs', logsTable],
      ]),
    };

    const report = inspectSchema(schema);
    expect(report.lowConfidenceCount).toBe(0);

    const now = new Date(DEFAULT_REFERENCE_DATE.getTime());
    const ctx = {
      faker: createCellFaker(99, now),
      now,
      row: {},
      attempt: 0,
    };
    const planVal = String(resolveBuiltinRule(teamsTable, planCol).generate(ctx));
    const subStatusVal = String(resolveBuiltinRule(teamsTable, subStatusCol).generate(ctx));
    const cusVal = String(resolveBuiltinRule(teamsTable, cusCol).generate(ctx));
    const subVal = String(resolveBuiltinRule(teamsTable, subCol).generate(ctx));
    const prodVal = String(resolveBuiltinRule(teamsTable, prodCol).generate(ctx));
    const themeVal = String(resolveBuiltinRule(teamsTable, themeCol).generate(ctx));
    const roleVal = String(resolveBuiltinRule(invitationsTable, roleCol).generate(ctx));
    const invStatusVal = String(resolveBuiltinRule(invitationsTable, invStatusCol).generate(ctx));
    const tsVal = resolveBuiltinRule(logsTable, tsCol).generate(ctx);

    expect(['Free', 'Starter', 'Base', 'Pro', 'Plus', 'Team', 'Enterprise']).toContain(planVal);
    expect(['active', 'trialing', 'past_due', 'canceled']).toContain(subStatusVal);
    expect(cusVal).toMatch(/^cus_[A-Za-z0-9]{14}$/);
    expect(subVal).toMatch(/^sub_[A-Za-z0-9]{14}$/);
    expect(prodVal).toMatch(/^prod_[A-Za-z0-9]{14}$/);
    expect(themeVal).toBe('light');
    expect(['owner', 'admin', 'member']).toContain(roleVal);
    expect(['pending', 'accepted', 'expired', 'revoked']).toContain(invStatusVal);
    expect(tsVal).toBeInstanceOf(Date);
  });

  it('infers OAuth/API/hash/AI/binary/JSON-array/CHECK-constant heuristics cleanly', () => {
    const tokenHashCol = col({ name: 'token_hash', propertyName: 'tokenHash' });
    const challengeCol = col({ name: 'code_challenge', propertyName: 'codeChallenge' });
    const challengeMethodCol = col({
      name: 'code_challenge_method',
      propertyName: 'codeChallengeMethod',
    });
    const providerCol = col({ name: 'provider' });
    const redirectUrisCol = col({
      name: 'redirect_uris',
      propertyName: 'redirectUris',
      dataType: { kind: 'array', element: { kind: 'string' } },
    });
    const grantTypesCol = col({
      name: 'grant_types',
      propertyName: 'grantTypes',
      dataType: { kind: 'array', element: { kind: 'string' } },
    });
    const oauthTable = makeTable('oauth_clients', [
      tokenHashCol,
      challengeCol,
      challengeMethodCol,
      providerCol,
      redirectUrisCol,
      grantTypesCol,
    ]);

    const methodCol = col({ name: 'method' });
    const statusCodeCol = col({
      name: 'status_code',
      propertyName: 'statusCode',
      dataType: { kind: 'integer' },
    });
    const promptTokensCol = col({
      name: 'prompt_tokens',
      propertyName: 'promptTokens',
      dataType: { kind: 'integer' },
    });
    const messagesCol = col({
      name: 'messages',
      dataType: { kind: 'json', shape: 'array' },
    });
    const singletonIdCol = col({
      name: 'singleton_id',
      dataType: { kind: 'integer', min: 1, max: 1 },
    });
    const saltCol = col({ name: 'salt', dataType: { kind: 'binary' } });
    const apiTable = makeTable('api_logs', [
      methodCol,
      statusCodeCol,
      promptTokensCol,
      messagesCol,
      singletonIdCol,
      saltCol,
    ]);

    const schema: SchemaMeta = {
      tables: new Map([
        ['oauth_clients', oauthTable],
        ['api_logs', apiTable],
      ]),
    };

    const report = inspectSchema(schema);
    expect(report.lowConfidenceCount).toBe(0);

    const now = new Date(DEFAULT_REFERENCE_DATE.getTime());
    const ctx = { faker: createCellFaker(77, now), now, row: {}, attempt: 0 };

    expect(String(resolveBuiltinRule(oauthTable, tokenHashCol).generate(ctx))).toMatch(
      /^[0-9a-f]{64}$/,
    );
    expect(String(resolveBuiltinRule(oauthTable, challengeMethodCol).generate(ctx))).toBe('S256');
    expect(Array.isArray(resolveBuiltinRule(oauthTable, redirectUrisCol).generate(ctx))).toBe(true);
    expect(resolveBuiltinRule(oauthTable, grantTypesCol).generate(ctx)).toEqual([
      'authorization_code',
      'refresh_token',
    ]);
    expect(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).toContain(
      String(resolveBuiltinRule(apiTable, methodCol).generate(ctx)),
    );
    expect([200, 201, 204, 400, 401, 404, 500]).toContain(
      Number(resolveBuiltinRule(apiTable, statusCodeCol).generate(ctx)),
    );
    const tokens = Number(resolveBuiltinRule(apiTable, promptTokensCol).generate(ctx));
    expect(tokens).toBeGreaterThanOrEqual(10);
    expect(tokens).toBeLessThanOrEqual(4000);
    expect(resolveBuiltinRule(apiTable, messagesCol).generate(ctx)).toEqual([]);
    expect(resolveBuiltinRule(apiTable, singletonIdCol).generate(ctx)).toBe(1);
    const salt = resolveBuiltinRule(apiTable, saltCol).generate(ctx);
    expect(salt).toBeInstanceOf(Uint8Array);
    expect((salt as Uint8Array).length).toBe(32);
  });

  it('keeps generated numbers inside CHECK bounds, even outside the preferred range', () => {
    const now = new Date(DEFAULT_REFERENCE_DATE.getTime());
    const cases: readonly (readonly [string, ColumnMeta['dataType'], number, number])[] = [
      ['big_code', { kind: 'integer', min: 200_000 }, 200_000, Number.MAX_SAFE_INTEGER],
      ['zork', { kind: 'decimal', min: 50_000 }, 50_000, Number.MAX_SAFE_INTEGER],
      ['ratio', { kind: 'decimal', min: 0, max: 1 }, 0, 1],
      ['price', { kind: 'decimal', max: 2 }, 0, 2],
      ['price_cents', { kind: 'integer', max: 50 }, 0, 50],
      ['rating', { kind: 'integer', min: 7, max: 9 }, 7, 9],
      ['quantity', { kind: 'integer', min: 1001 }, 1001, Number.MAX_SAFE_INTEGER],
      ['status_code', { kind: 'integer', min: 500 }, 500, 599],
      ['balance_offset', { kind: 'integer', max: -5 }, Number.MIN_SAFE_INTEGER, -5],
    ];

    for (const [name, dataType, min, max] of cases) {
      const column = col({ name, dataType });
      const rule = resolveBuiltinRule(makeTable('things', [column]), column);
      for (let seed = 0; seed < 50; seed++) {
        const value = Number(
          rule.generate({ faker: createCellFaker(seed, now), now, row: {}, attempt: 0 }),
        );
        expect(value, name).toBeGreaterThanOrEqual(min);
        expect(value, name).toBeLessThanOrEqual(max);
      }
    }
  });

  it('does not treat payment_method or shipping_method as an HTTP method', () => {
    const now = new Date(DEFAULT_REFERENCE_DATE.getTime());
    for (const name of ['payment_method', 'shipping_method']) {
      const column = col({ name });
      const rule = resolveBuiltinRule(makeTable('orders', [column]), column);
      expect(rule.reason).not.toBe('HTTP method');
      const value = rule.generate({ faker: createCellFaker(1, now), now, row: {}, attempt: 0 });
      expect(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).not.toContain(value);
    }
  });
});
