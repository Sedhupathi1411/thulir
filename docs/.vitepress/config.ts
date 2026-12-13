import { defineConfig } from 'vitepress';

export default defineConfig({
  title: 'Thulir (துளிர்)',
  description:
    'Deterministic, git-branch-safe database seeding and test factories for TypeScript ORMs.',
  cleanUrls: true,
  lastUpdated: true,

  head: [
    ['meta', { name: 'theme-color', content: '#16a34a' }],
    ['meta', { property: 'og:title', content: 'Thulir (துளிர்)' }],
    [
      'meta',
      {
        property: 'og:description',
        content:
          'Deterministic, git-branch-safe database seeding and test factories for TypeScript ORMs.',
      },
    ],
  ],

  themeConfig: {
    siteTitle: 'Thulir (துளிர்)',

    nav: [
      { text: 'Guide', link: '/getting-started' },
      { text: 'CLI', link: '/cli' },
      {
        text: 'Deploy & DBs',
        items: [
          { text: 'Cloudflare D1 & DO SQLite', link: '/cloudflare-d1' },
          { text: 'Serverless Postgres', link: '/postgres' },
        ],
      },
      {
        text: 'Examples',
        link: 'https://github.com/Sedhupathi1411/thulir/tree/main/examples',
      },
    ],

    sidebar: [
      {
        text: 'Core Guide',
        items: [
          { text: 'Getting Started', link: '/getting-started' },
          { text: 'Data Engine & Cell DAG', link: '/data-engine' },
          { text: 'Plans, Scenarios & Tests', link: '/plans-and-scenarios' },
          { text: 'Determinism & Staging Sync', link: '/determinism-and-staging' },
        ],
      },
      {
        text: 'Tooling',
        items: [{ text: 'CLI Reference', link: '/cli' }],
      },
      {
        text: 'Cloudflare & Databases',
        items: [
          { text: 'Cloudflare D1 & DO SQLite', link: '/cloudflare-d1' },
          { text: 'Serverless PostgreSQL', link: '/postgres' },
        ],
      },
    ],

    search: {
      provider: 'local',
    },

    socialLinks: [{ icon: 'github', link: 'https://github.com/Sedhupathi1411/thulir' }],

    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Thulir (துளிர்) — Deterministic TypeScript ORM Seeding',
    },
  },
});
