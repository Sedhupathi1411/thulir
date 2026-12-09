import { defineDataset } from 'thulir/drizzle';
import { organizations } from '../../db/schema.ts';
import locations from '../data/locations.json' with { type: 'json' };

// Bound directly to real Drizzle schema columns (zero magic strings):
// - TypeScript infers the required record shape from `organizations.{countryCode,city,timezone}`
// - Imported JSON (`locations.json`) is type-checked against those columns at compile time
// - Also supports sync/async loader (`records: async () => ...`) or library adapter (`pick: (constraints, prng) => ...`)
export const orgGeoDataset = defineDataset({
  name: 'org-geo',
  columns: {
    countryCode: organizations.countryCode,
    city: organizations.city,
    timezone: organizations.timezone,
  },
  records: locations,
});
