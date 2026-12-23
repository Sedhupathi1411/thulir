import type { HeuristicInput, InferContext } from './types.ts';
import { normalizedTableInfo } from './utils.ts';

// Any entry of one list must read well with any entry of the others. Three lists give thousands of
// titles: people use `matchBy: tasks.title`, so repeats should stay rare.

const ARTICLE_OPENINGS: readonly ((topic: string) => string)[] = [
  (topic) => `A beginner's guide to ${topic}`,
  (topic) => `What I learned from ${topic}`,
  (topic) => `Five mistakes to avoid when ${topic}`,
  (topic) => `The hidden cost of ${topic}`,
  (topic) => `A simple plan for ${topic}`,
  (topic) => `What nobody tells you about ${topic}`,
  (topic) => `Some notes on ${topic}`,
  (topic) => `An honest look at ${topic}`,
  (topic) => `Is ${topic} worth it?`,
  (topic) => `The case for ${topic}`,
  (topic) => `Everything you need for ${topic}`,
];

const ARTICLE_TOPICS = [
  'baking bread at home',
  'building a side project',
  'buying second-hand clothes',
  'cooking for friends',
  'cycling to work',
  'fixing old furniture',
  'giving a first talk',
  'growing vegetables',
  'hosting a book club',
  'keeping a journal',
  'learning a language',
  'learning to draw',
  'learning to swim',
  'leading a small team',
  'living without a car',
  'managing a remote team',
  'moving to a new city',
  'organising a street party',
  'planning a long trip',
  'playing the piano',
  'reading more books',
  'renovating a small kitchen',
  'running a marathon',
  'running a small shop',
  'saving for a house',
  'starting a newsletter',
  'starting a podcast',
  'switching careers',
  'taking better photos',
  'teaching evening classes',
  'travelling by train',
  'volunteering locally',
  'walking every morning',
  'working four days a week',
  'working from home',
  'writing every day',
] as const;

const ARTICLE_ENDINGS = [
  '',
  '',
  ' after a long break',
  ' as a complete beginner',
  ' in a busy year',
  ' in winter',
  ' on a small budget',
  ' after forty',
  ' with little free time',
  ' with young children',
  ' without burning out',
] as const;

const TASK_ACTIONS = [
  'Check',
  'Clean up',
  'Discuss',
  'Document',
  'Finish',
  'Fix',
  'Improve',
  'Redesign',
  'Review',
  'Rework',
  'Simplify',
  'Test',
  'Update',
] as const;

const TASK_SUBJECTS = [
  'account settings',
  'activity feed',
  'admin dashboard',
  'billing page',
  'booking calendar',
  'checkout form',
  'comment section',
  'contact form',
  'cookie banner',
  'customer list',
  'date picker',
  'delivery options',
  'email templates',
  'empty states',
  'error messages',
  'export button',
  'file upload',
  'footer links',
  'help pages',
  'image gallery',
  'import screen',
  'invitation email',
  'invoice layout',
  'landing page',
  'language menu',
  'login form',
  'mobile menu',
  'notification settings',
  'onboarding steps',
  'order history',
  'password reset',
  'payment reminders',
  'pricing table',
  'privacy notice',
  'product photos',
  'profile page',
  'release notes',
  'search filters',
  'shopping cart',
  'sidebar',
  'sign-up form',
  'status page',
  'support inbox',
  'team permissions',
  'usage report',
  'user roles',
  'weekly summary',
  'welcome screen',
] as const;

const TASK_CONTEXTS = [
  '',
  '',
  ' after customer feedback',
  ' before the next release',
  ' for admins',
  ' for company accounts',
  ' for existing customers',
  ' for free accounts',
  ' for guests',
  ' for mobile users',
  ' for new customers',
  ' for screen readers',
  ' for small screens',
  ' for the demo',
  ' for the spring campaign',
  ' for the support team',
  ' in dark mode',
  ' on older phones',
  ' on tablets',
  ' with the design team',
] as const;

const ARTICLE_TABLES = new Set(['post', 'posts', 'article', 'articles', 'blog', 'blogs']);
const TASK_TABLES = new Set([
  'task',
  'tasks',
  'todo',
  'todos',
  'issue',
  'issues',
  'ticket',
  'tickets',
]);

type Faker = InferContext['faker'];

/** Titles that fit the table, or undefined when its name says too little */
export function titlesFor({
  table,
  key,
}: HeuristicInput): { reason: string; generate: (faker: Faker) => string } | undefined {
  // `image_title` and the like describe something else than the row
  if (key !== 'title' && key !== 'headline' && key !== 'subject') return undefined;
  const { joined, last } = normalizedTableInfo(table);

  // A job post is titled after the job
  if (ARTICLE_TABLES.has(last) && !joined.includes('job')) {
    return {
      reason: `table-aware article title (${table.name})`,
      generate: ({ helpers }) => {
        const topic = helpers.arrayElement(ARTICLE_TOPICS) + helpers.arrayElement(ARTICLE_ENDINGS);
        return helpers.arrayElement(ARTICLE_OPENINGS)(topic);
      },
    };
  }
  if (TASK_TABLES.has(last)) {
    return {
      reason: `table-aware task title (${table.name})`,
      generate: ({ helpers }) =>
        `${helpers.arrayElement(TASK_ACTIONS)} the ${helpers.arrayElement(TASK_SUBJECTS)}${helpers.arrayElement(TASK_CONTEXTS)}`,
    };
  }
  return undefined;
}
