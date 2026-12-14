import type { ColumnDataType } from '../../schema/types.ts';
import type { InferContext } from './types.ts';
import { clampString } from './utils.ts';

export function generateSqlFallback(dataType: ColumnDataType, ctx: InferContext): unknown {
  const { faker, now, attempt } = ctx;

  switch (dataType.kind) {
    case 'uuid':
      return faker.string.uuid();
    case 'enum':
      return faker.helpers.arrayElement(dataType.variants);
    case 'boolean':
      return faker.datatype.boolean();
    case 'integer': {
      const maxByBytes = dataType.bytes === 1 ? 100 : dataType.bytes === 2 ? 10_000 : 100_000;
      const min = dataType.unsigned ? 0 : 1;
      return faker.number.int({ min, max: maxByBytes });
    }
    case 'decimal': {
      const scale = dataType.scale ?? 2;
      const val = faker.number.float({ min: 1, max: 10_000, fractionDigits: scale });
      return dataType.asString ? val.toFixed(scale) : val;
    }
    case 'string': {
      const raw = attempt > 0 ? `${faker.word.sample()}_${attempt}` : faker.lorem.words(2);
      return clampString(raw, dataType.maxLength);
    }
    case 'datetime':
      return faker.date.past({ years: 1, refDate: now });
    case 'date':
      return faker.date.past({ years: 1, refDate: now }).toISOString().slice(0, 10);
    case 'time':
      return faker.date.past({ years: 1, refDate: now }).toISOString().slice(11, 19);
    case 'json':
      return { value: faker.word.sample() };
    case 'binary':
      return new Uint8Array([faker.number.int({ min: 0, max: 255 })]);
    case 'array':
      return [generateSqlFallback(dataType.element, ctx)];
    case 'unknown':
      return faker.string.alphanumeric(8);
  }
}
