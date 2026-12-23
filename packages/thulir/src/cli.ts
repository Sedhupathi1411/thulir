#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { exitFromChild, isLaunchedChild, launch } from '@thulir/cli/launcher';
import { unsupportedNodeMessage } from '@thulir/cli/node-version';

const unsupported = unsupportedNodeMessage(process.versions);
if (unsupported) {
  console.error(unsupported);
  process.exit(1);
}

if (isLaunchedChild()) {
  // Loaded only here, because the launcher just waits and should start quickly
  const { runCli } = await import('@thulir/cli');
  // Exits explicitly, so that open connection pools (postgres.js, pg) do not keep it running
  await exitFromChild(await runCli());
} else {
  process.exit(await launch(fileURLToPath(import.meta.url), process.argv.slice(2)));
}
