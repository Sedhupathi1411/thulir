import { defineConfig } from 'vitepress';
import llmstxt from 'vitepress-plugin-llms';

export default defineConfig({
  title: 'Thulir (துளிர்)',
  description: 'Realistic, repeatable seed data for Drizzle ORM on Postgres and SQLite.',
  cleanUrls: true,
  lastUpdated: true,

  vite: {
    plugins: [
      llmstxt({
        domain: 'https://thulir-docs.pages.dev',
        ignoreFiles: ['README.md'],
      }),
    ],
  },

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo.svg' }],
    ['link', { rel: 'alternate', type: 'text/markdown', href: '/llms.txt', title: 'LLMs.txt' }],
    ['meta', { name: 'theme-color', content: '#16a34a' }],
    ['meta', { property: 'og:title', content: 'Thulir (துளிர்)' }],
    [
      'meta',
      {
        property: 'og:description',
        content: 'Realistic, repeatable seed data for Drizzle ORM on Postgres and SQLite.',
      },
    ],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:image', content: 'https://thulir-docs.pages.dev/social.png' }],
    ['meta', { property: 'og:image:width', content: '1280' }],
    ['meta', { property: 'og:image:height', content: '640' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],

  themeConfig: {
    logo: '/logo.svg',
    siteTitle: 'Thulir (துளிர்)',

    nav: [
      { text: 'Guide', link: '/getting-started' },
      { text: 'Tutorials', link: '/tutorials/' },
      { text: 'Cloudflare D1', link: '/cloudflare-d1' },
      { text: 'CLI', link: '/cli' },
      {
        text: 'Examples',
        link: 'https://github.com/sedhupathi-dev/thulir/tree/main/examples',
      },
    ],

    sidebar: [
      {
        text: 'Guide',
        items: [
          { text: 'Getting Started', link: '/getting-started' },
          { text: 'Plans, Scenarios & Tests', link: '/plans-and-scenarios' },
          { text: 'Factories, Matchers & Datasets', link: '/customizing-data' },
          { text: 'Shared Staging Databases', link: '/staging' },
          { text: 'Better Auth Sign-In', link: '/better-auth' },
          { text: 'CLI Reference', link: '/cli' },
          { text: 'Cloudflare D1 & DO SQLite', link: '/cloudflare-d1' },
          { text: 'Compared with drizzle-seed', link: '/comparison' },
        ],
      },
      {
        text: 'Tutorials',
        items: [
          { text: 'Seed a Blog', link: '/tutorials/blog' },
          { text: 'A Shop Where the Totals Add Up', link: '/tutorials/shop' },
          { text: 'Two Branches, One Staging DB', link: '/tutorials/branches-and-staging' },
        ],
      },
      {
        text: 'Under the Hood',
        items: [
          { text: 'Determinism & Staging Sync', link: '/determinism-and-staging' },
          { text: 'Data Engine & Cell DAG', link: '/data-engine' },
        ],
      },
    ],

    search: {
      provider: 'local',
    },

    socialLinks: [{ icon: 'github', link: 'https://github.com/sedhupathi-dev/thulir' }],

    footer: {
      message:
        'Released under the MIT License · <a href="/llms.txt">llms.txt</a> · <a href="/llms-full.txt">llms-full.txt</a>',
      copyright: 'Thulir (துளிர்) — Deterministic TypeScript ORM Seeding',
    },
  },
});
