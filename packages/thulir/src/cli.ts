#!/usr/bin/env node
import { runCli } from '@thulir/cli';

const exitCode = await runCli();
if (exitCode !== 0) {
  process.exit(exitCode);
}
