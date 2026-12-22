#!/usr/bin/env node
import { runCli, unsupportedNodeMessage } from '@thulir/cli';

const unsupported = unsupportedNodeMessage(process.versions);
if (unsupported) {
  console.error(unsupported);
  process.exit(1);
}

const exitCode = await runCli();
// Explicitly exit so open DB connection pools (postgres.js, pg)
// loaded via workspace auto-discovery do not keep the CLI process hanging.
process.exit(exitCode);
