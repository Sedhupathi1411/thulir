import { appScenario } from './app.ts';

export const stagingScenario = appScenario.with(
  {
    acmeMembers: 12,
    orgs: 8,
    usersPerOrg: { min: 5, max: 20 },
    tasksPerUser: { min: 0, max: 8 },
  },
  { name: 'staging' },
);

export default stagingScenario;
