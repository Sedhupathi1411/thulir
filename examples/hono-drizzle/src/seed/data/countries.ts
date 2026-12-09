import type { countries } from '../../db/schema.ts';

// Strictly typed against the Drizzle `countries` table — omitting any `.notNull()` column fails typecheck
export const COUNTRIES_DATA: readonly (typeof countries.$inferInsert)[] = [
  { code: 'IN', name: 'India', currency: 'INR' },
  { code: 'US', name: 'United States', currency: 'USD' },
  { code: 'GB', name: 'United Kingdom', currency: 'GBP' },
  { code: 'DE', name: 'Germany', currency: 'EUR' },
  { code: 'JP', name: 'Japan', currency: 'JPY' },
];
