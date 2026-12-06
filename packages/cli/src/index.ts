export const CLI_VERSION = '0.0.1';

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const [command] = argv;

  if (!command || command === '--help' || command === '-h') {
    console.log(
      [
        'thulir (துளிர்) — Deterministic, git-safe database seeding',
        '',
        'Usage:',
        '  thulir <command> [options]',
        '',
        'Commands:',
        '  run <scenario>       Execute a seed scenario',
        '  dry-run <scenario>   Preview a seed scenario without writing to the database',
        '  validate             Validate factories and scenarios against your ORM schema',
      ].join('\n'),
    );
    return 0;
  }

  if (command === '--version' || command === '-v') {
    console.log(`thulir ${CLI_VERSION}`);
    return 0;
  }

  console.error(`Unknown command: ${command}. Run "thulir --help" for usage.`);
  return 1;
}
