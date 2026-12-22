# Better Auth: Users Who Can Sign In

Seeded users are more useful when you can log in as them. [Better Auth](https://www.better-auth.com) keeps passwords in its `account` table, so each user needs an account row with a real password hash.

This recipe is for email and password sign-in.

::: warning Everyone who reads your repository knows this password
Use it for local and private databases. If your staging site can be reached from the internet, choose a different password there and keep its hash out of git.
:::

## 1. Hash a password

Run this once in your project and copy the output:

```bash
node -e "import('better-auth/crypto').then(async (c) => console.log(await c.hashPassword('password1234')))"
```

Keep the hash in your seed file rather than calling `hashPassword` there. It returns a different hash each time, so your seed data would change on every run.

## 2. Write the scenario

`schema` is the file that `npx @better-auth/cli generate` created, or your own schema that includes those tables.

```ts
// src/seed.ts
import { createThulir, defineFactory } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

// The hash of "password1234", from the command above
const PASSWORD_HASH =
  'be58a1a3488181cb06d3f5819abceedb:b1b72af7184cd4ddbbf21f637efe7178a533729c25965b90f8d6da5dab198d3e92c4bd2c9abb0c9d00a0c775047370007bc7020eddeca1266cdbeb692f52d593';

const userFactory = defineFactory(schema.user, {
  matchBy: schema.user.email,
  columns: { emailVerified: true },
});

const passwordFactory = defineFactory(schema.account, {
  matchBy: [schema.account.userId, schema.account.providerId],
  columns: {
    providerId: 'credential',
    accountId: ({ row }) => row.userId,
    password: PASSWORD_HASH,
    // Only used by social logins
    accessToken: null,
    refreshToken: null,
    idToken: null,
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
    scope: null,
  },
});

export const thulir = createThulir({ schema, factories: [userFactory, passwordFactory] });

export const localDev = thulir.defineScenario('local-dev', { seed: 'v1' }, (plan) => {
  const admin = plan.add(userFactory, { name: 'Ada Admin', email: 'admin@acme.com' });
  plan.add(passwordFactory, { userId: admin });

  plan.group('members', () => {
    const members = plan.addMany(userFactory, 10);
    plan.forEach(members, () => {
      plan.add(passwordFactory);
    });
  });
});

export { db };
```

- **`providerId: 'credential'`** is how Better Auth marks an email and password account.
- **`matchBy` on the account** matters on staging. If a teammate has already signed up as `admin@acme.com`, `skipExisting` keeps their account and password instead of adding a second one.

## 3. Run it and sign in

```bash
npx thulir run local-dev --mode reset
```

Sign in as `admin@acme.com` with `password1234`. The ten generated members have the same password; look up their emails in the `user` table.

You do not need to seed `session` or `verification`. Better Auth creates those rows when somebody signs in.

::: details Did you change how Better Auth hashes passwords?
If your config sets `emailAndPassword.password.hash`, create the hash with that function instead.
:::

_Tested with Better Auth 1.7 and Drizzle ORM 0.45 on Postgres._
