export interface ProdGuardInput {
  readonly environment?: string;
  readonly connectionUrl?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface ProdGuardResult {
  readonly isProduction: boolean;
  readonly reasons: readonly string[];
}

export function checkProductionTarget(_input: ProdGuardInput): ProdGuardResult {
  throw new Error('Not implemented: checkProductionTarget');
}
