import { appScenario } from './app.ts';

export const localDevScenario = appScenario.with(
  {
    acmeMembers: 4,
    orgs: 2,
    usersPerOrg: { min: 2, max: 5 },
    tasksPerUser: { min: 1, max: 3 },
  },
  { name: 'local-dev' },
);

export default localDevScenario;
