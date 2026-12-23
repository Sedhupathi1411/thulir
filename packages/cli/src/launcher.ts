import { fork } from 'node:child_process';
import { constants } from 'node:os';

const CHILD_FLAG = 'THULIR_CHILD';
const EXIT_GRACE_MS = 1_000;

/** Whether this process is the one that does the work. Clears the flag, so nothing inherits it. */
export function isLaunchedChild(): boolean {
  const isChild = process.env[CHILD_FLAG] === '1' && process.send !== undefined;
  delete process.env[CHILD_FLAG];
  // Do not keep writing to the database when the launcher was killed
  if (isChild) process.on('disconnect', () => process.exit(1));
  return isChild;
}

/** Tells the launcher that the work is done, then exits. */
export async function exitFromChild(exitCode: number): Promise<never> {
  await new Promise<void>((resolve) => {
    process.send?.({ thulirExitCode: exitCode }, () => resolve());
  });
  process.exit(exitCode);
}

/**
 * Runs `entry` in a child process and resolves to its exit code. Node sometimes freezes inside
 * `process.exit()` after loading PGlite, where no code of ours can run any more. A child that has
 * reported its result but does not exit is therefore ended from here.
 */
export function launch(entry: string, argv: readonly string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = fork(entry, [...argv], {
      env: { ...process.env, [CHILD_FLAG]: '1' },
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });
    let reported: number | undefined;
    let timer: NodeJS.Timeout | undefined;

    // The terminal sends Ctrl+C to the child as well, so only wait for it to stop
    const onInterrupt = (): void => {};
    const onTerminate = (): void => void child.kill('SIGTERM');
    process.on('SIGINT', onInterrupt);
    process.on('SIGTERM', onTerminate);

    child.on('message', (message) => {
      const code = (message as { thulirExitCode?: unknown } | null)?.thulirExitCode;
      if (typeof code !== 'number') return;
      reported = code;
      timer = setTimeout(() => child.kill('SIGKILL'), EXIT_GRACE_MS);
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
      resolve(reported ?? code ?? 128 + (signal ? constants.signals[signal] : 1));
    });
  });
}
