export interface InspectCommandOptions {
  readonly cwd?: string;
  readonly json?: boolean;
  readonly lowOnly?: boolean;
}

export function executeInspectCommand(_options?: InspectCommandOptions): Promise<number> {
  throw new Error('Not implemented: executeInspectCommand');
}
