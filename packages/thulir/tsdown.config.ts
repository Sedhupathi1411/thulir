import { defineConfig } from 'tsdown';

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      drizzle: 'src/drizzle.ts',
    },
    format: ['esm'],
    dts: {
      tsc: {
        eager: true,
      },
    },
    clean: true,
    deps: {
      alwaysBundle: ['@thulir/core', '@thulir/drizzle'],
      neverBundle: ['@faker-js/faker', 'drizzle-orm'],
    },
  },
  {
    entry: {
      cli: 'src/cli.ts',
    },
    format: ['esm'],
    dts: false,
    clean: false,
    deps: {
      alwaysBundle: ['@thulir/core', '@thulir/drizzle', '@thulir/cli'],
      neverBundle: ['@faker-js/faker', 'drizzle-orm'],
    },
  },
]);
