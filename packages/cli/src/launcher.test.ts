import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Each test starts two Node processes, which is slow on a busy machine
vi.setConfig({ testTimeout: 30_000 });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'thulir-launcher-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** Starts a launcher whose child runs `work`, the way the published command does. */
async function start(work: string) {
  const launcher = JSON.stringify(path.resolve(import.meta.dirname, 'launcher.ts'));
  const entry = path.join(dir, 'entry.mjs');
  await writeFile(
    entry,
    `import { exitFromChild, isLaunchedChild, launch } from ${launcher};
    if (!isLaunchedChild()) process.exit(await launch(process.argv[1], process.argv.slice(2)));
    ${work}`,
  );
  const child = spawn(process.execPath, [entry, 'an argument'], { stdio: 'pipe' });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  const exit = new Promise<number | null>((resolve) => child.on('close', resolve));
  return { child, exit, output: () => output };
}

it('passes on arguments, output and the exit code', async () => {
  const run = await start('console.log(process.argv[2]); await exitFromChild(3);');
  expect(await run.exit).toBe(3);
  expect(run.output()).toBe('an argument\n');
});

it.each([0, 1])('ends a child that freezes while exiting, and keeps exit code %i', async (code) => {
  const freeze = 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)';
  const run = await start(
    `process.on('exit', () => ${freeze}); console.log('done'); await exitFromChild(${code});`,
  );
  expect(await run.exit).toBe(code);
  expect(run.output()).toBe('done\n');
});

it('fails when the child crashes before it has a result', async () => {
  const run = await start("throw new Error('crash');");
  expect(await run.exit).toBe(1);
});

it('never ends a child that is still working', async () => {
  const run = await start('await new Promise((r) => setTimeout(r, 2500)); await exitFromChild(0);');
  expect(await run.exit).toBe(0);
});

it.each([
  ['SIGTERM', 143],
  ['SIGKILL', null],
] as const)('stops the child when the launcher gets %s', async (signal, code) => {
  const run = await start('console.log(process.pid); setInterval(() => {}, 1000);');
  await expect.poll(run.output, { timeout: 15_000 }).toMatch(/\d\n/);
  const pid = Number(run.output());
  run.child.kill(signal);
  expect(await run.exit).toBe(code);
  await expect.poll(() => isRunning(pid), { timeout: 5_000 }).toBe(false);
});

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
