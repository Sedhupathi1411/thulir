import type { CountSpec } from 'thulir';
import { countries, organizations } from '../../db/schema.ts';
import { COUNTRIES_DATA } from '../data/countries.ts';
import { taskFactory } from '../factories/tasks.ts';
import { userFactory } from '../factories/users.ts';
import { defineScenario } from '../index.ts';

export interface AppScaleParams {
  readonly acmeMembers?: number;
  readonly orgs?: number;
  readonly usersPerOrg?: CountSpec;
  readonly tasksPerUser?: CountSpec;
}

export const appScenario = defineScenario(
  'app',
  { seed: 'v1' },
  (plan, params: AppScaleParams = {}) => {
    const acmeMembers = params.acmeMembers ?? 12;
    const orgCount = params.orgs ?? 8;
    const usersPerOrg = params.usersPerOrg ?? { min: 5, max: 20 };
    const tasksPerUser = params.tasksPerUser ?? { min: 0, max: 8 };

    // 1. Real reference table seeded directly from real data (idempotent upsertMany)
    plan.upsertMany(countries, COUNTRIES_DATA, { on: countries.code });

    // 2. Auto-anchored demo org & admin — `{ countryCode: 'US' }` filters `orgGeoDataset`
    //    so `city` and `timezone` automatically align to a real US city!
    const acme = plan.add(organizations, {
      slug: 'acme',
      name: 'Acme Corp',
      countryCode: 'US',
    });
    const admin = plan.add(userFactory.traits.admin, {
      orgId: acme,
      email: 'admin@acme.com',
    });
    const members = plan.addMany(userFactory, acmeMembers, { orgId: acme });

    plan.forEach([admin, members], () => {
      // assigneeId auto-inherited from the enclosing forEach scope
      plan.addMany(taskFactory, { min: 2, max: 6 }, { orgId: acme });
    });

    // 3. Generated orgs pick aligned `{ countryCode, city, timezone }` from `orgGeoDataset`
    plan.group('generated-orgs', () => {
      const orgs = plan.addMany(organizations, orgCount);
      plan.forEach(orgs, () => {
        // orgId auto-inherited from `orgs`
        const orgUsers = plan.addMany(userFactory, usersPerOrg);
        plan.forEach(orgUsers, () => {
          // both orgId and assigneeId auto-inherited from nested scopes
          plan.addMany(taskFactory, tasksPerUser);
        });
      });
    });
  },
);
