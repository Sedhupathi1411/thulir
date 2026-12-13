import { createThulir, defineFactory } from 'thulir/drizzle';
import * as doSchema from '../db/do-schema.ts';

export const cardFactory = defineFactory(doSchema.cards, {
  columns: {
    title: ({ faker }) => faker.hacker.phrase(),
    points: ({ faker }) => faker.helpers.arrayElement([1, 2, 3, 5, 8]),
  },
});

export const doThulir = createThulir({
  schema: doSchema,
  referenceDate: '2025-01-01T00:00:00.000Z',
  factories: [cardFactory],
  dbLimits: { maxParams: 100 },
});

export const workspaceScenario = doThulir.defineScenario(
  'tenant-workspace',
  { seed: 'tenant-v1' },
  (plan, params: { boards?: number; cardsPerBoard?: number } = {}) => {
    const boardCount = params.boards ?? 2;
    const cardsPerBoard = params.cardsPerBoard ?? 4;

    const roadmap = plan.add(doSchema.boards, { slug: 'roadmap', name: 'Product Roadmap' });
    plan.addMany(cardFactory, cardsPerBoard, { boardId: roadmap });

    plan.group('extra-boards', () => {
      const extraBoards = plan.addMany(doSchema.boards, boardCount);
      plan.forEach(extraBoards, () => {
        plan.addMany(cardFactory, cardsPerBoard);
      });
    });
  },
);
