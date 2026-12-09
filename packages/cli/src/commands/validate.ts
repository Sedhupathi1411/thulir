export interface ValidateCommandOptions {
  readonly scenario?: string;
  readonly cwd?: string;
}

export function executeValidateCommand(_options: ValidateCommandOptions): Promise<number> {
  throw new Error('Not implemented: executeValidateCommand');
}
