import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Tenant-isolated schema stored inside each org's Durable Object SQLite instance
export const boards = sqliteTable('boards', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
});

export const cards = sqliteTable('cards', {
  id: text('id').primaryKey(),
  boardId: text('board_id')
    .notNull()
    .references(() => boards.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  status: text('status', { enum: ['backlog', 'doing', 'done'] })
    .notNull()
    .default('backlog'),
  points: integer('points').notNull(),
});

export const DO_SCHEMA_DDL = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS boards (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cards (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'backlog',
    points INTEGER NOT NULL
  );
`;
