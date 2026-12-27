---
layout: home

hero:
  name: Thulir (துளிர்)
  text: Database seeding for Drizzle ORM
  tagline: Generate realistic, repeatable data for local dev, staging, and tests — in Node.js, Bun, Deno, or Cloudflare Workers.
  image:
    src: /logo.svg
    alt: Thulir sprout logo
  actions:
    - theme: brand
      text: Get Started
      link: /getting-started
    - theme: alt
      text: GitHub
      link: https://github.com/Sedhupathi1411/thulir

features:
  - title: Zero boilerplate to start
    details: Pass your Drizzle tables directly. Names, emails, slugs, and dates are filled realistically and stay consistent automatically.
  - title: Same data on every machine
    details: Your laptop, your teammates, and staging get identical seed data — adding new tables or columns won't shift existing rows.
  - title: Safe for staging & tests
    details: Re-seed staging without overwriting manual edits, and roll back seeded rows automatically after every test.
  - title: Works everywhere Drizzle does
    details: Supports Postgres, SQLite, Turso, Cloudflare D1, and Durable Object SQLite — with no Node-only core dependencies.
---

<div style="max-width: 720px; margin: 2.5rem auto 0;">

## What it looks like

<img src="/demo.svg" alt="An empty database is seeded with users. Running the command again gives the same rows.">

```ts
// src/seed.ts
import { createThulir } from 'thulir/drizzle';
import { db } from './db';
import * as schema from './db/schema';

const thulir = createThulir({ schema });
const plan = thulir.createPlan(db, { seed: 'v1' });

const acme = plan.add(schema.organizations, { slug: 'acme', name: 'Acme Corp' });
plan.add(schema.users, { orgId: acme, email: 'admin@acme.com', role: 'admin' });
plan.addMany(schema.users, 10, { orgId: acme });

await plan.push({ mode: 'reset' });
```

</div>
