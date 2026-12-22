import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import type { SeedMode } from 'thulir';
import * as doSchema from './db/do-schema.ts';
import { doThulir, workspaceScenario } from './seed/do.ts';

export function createWorkspaceService(storage: DurableObjectStorage) {
  const db = drizzle(storage, { schema: doSchema });

  return {
    initSchema(): void {
      storage.sql.exec(doSchema.DO_SCHEMA_DDL);
    },

    async seedWorkspace(orgSlug: string, mode: SeedMode = 'skipExisting') {
      // Root seed includes `orgSlug` so every tenant DO gets isolated deterministic data
      const result = await doThulir.runScenario(db, workspaceScenario, {
        seed: `workspace:${orgSlug}`,
        mode,
        // Each Durable Object is its own database, so name the one this call is for
        target: `workspace:${orgSlug}`,
      });
      return result.summary;
    },

    listBoards() {
      return db.select().from(doSchema.boards).all();
    },

    listCards(boardId: string) {
      return db.select().from(doSchema.cards).where(eq(doSchema.cards.boardId, boardId)).all();
    },
  };
}
