import { DurableObject } from 'cloudflare:workers';
import type { SeedMode } from 'thulir';
import { createWorkspaceService } from './workspace-service.ts';

export interface Env {
  DB: D1Database;
  WORKSPACE_DO: DurableObjectNamespace<WorkspaceDO>;
}

export class WorkspaceDO extends DurableObject<Env> {
  private readonly service: ReturnType<typeof createWorkspaceService>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.service = createWorkspaceService(ctx.storage);
    ctx.blockConcurrencyWhile(async () => {
      this.service.initSchema();
    });
  }

  async seedWorkspace(orgSlug: string, mode: SeedMode = 'reset') {
    return this.service.seedWorkspace(orgSlug, mode);
  }

  async listBoards() {
    return this.service.listBoards();
  }

  async listCards(boardId: string) {
    return this.service.listCards(boardId);
  }
}
