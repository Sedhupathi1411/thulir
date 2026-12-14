#!/usr/bin/env node
import { runCli } from '@thulir/cli';

const exitCode = await runCli();
// Explicitly exit so open DB connection pools (postgres.js, pg, mysql2)
// loaded via workspace auto-discovery do not keep the CLI process hanging.
process.exit(exitCode);
