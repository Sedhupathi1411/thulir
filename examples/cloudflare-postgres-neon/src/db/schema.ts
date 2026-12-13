import {
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const projectStatusEnum = pgEnum('project_status', ['active', 'archived']);

export const workspaces = pgTable('workspaces', {
  id: uuid('id').primaryKey(),
  slug: varchar('slug', { length: 64 }).notNull().unique(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});

export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  slug: varchar('slug', { length: 64 }).notNull().unique(),
  name: text('name').notNull(),
  status: projectStatusEnum('status').notNull().default('active'),
  metadata: jsonb('metadata').$type<{ tier: string; region: string }>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});
