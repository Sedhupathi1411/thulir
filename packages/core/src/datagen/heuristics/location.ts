import type { HeuristicInput, InferredColumnRule } from './types.ts';
import { applyUniqueSalt, clampString, matchesExactOrSuffix } from './utils.ts';

const VENUE_TEMPLATES = [
  (city: string) => `${city} Convention Center`,
  (city: string) => `${city} Tech Auditorium`,
  (city: string) => `${city} Innovation Hall`,
  (city: string) => `${city} Civic Center`,
] as const;

export function resolveLocationHeuristic(
  { key }: HeuristicInput,
  maxLength?: number,
): InferredColumnRule | undefined {
  if (matchesExactOrSuffix(key, ['locale', 'language', 'lang'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'locale / language code',
      generate: ({ faker }) => {
        const locales =
          maxLength === 2
            ? ['en', 'de', 'fr', 'es', 'ja', 'hi']
            : ['en-US', 'en-GB', 'en-IN', 'de-DE', 'fr-FR', 'ja-JP'];
        return clampString(faker.helpers.arrayElement(locales), maxLength);
      },
    };
  }

  if (matchesExactOrSuffix(key, ['timezone', 'time_zone', 'tz'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'IANA timezone',
      generate: ({ faker }) => clampString(faker.location.timeZone(), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['country_code'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'ISO country code',
      generate: ({ faker }) => clampString(faker.location.countryCode('alpha-2'), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['country'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'country name',
      generate: ({ faker }) => clampString(faker.location.country(), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['city'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'city name',
      generate: ({ faker }) => clampString(faker.location.city(), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['state', 'province', 'region'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'state / region name',
      generate: ({ faker }) => clampString(faker.location.state(), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['postal_code', 'zip_code', 'zip', 'pincode']) || key === 'pin') {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'postal / zip code',
      generate: ({ faker }) => clampString(faker.location.zipCode(), maxLength),
    };
  }

  if (
    matchesExactOrSuffix(key, [
      'address',
      'street_address',
      'address_line_1',
      'address_line_2',
      'street',
    ])
  ) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'street address',
      generate: ({ faker }) => clampString(faker.location.streetAddress(), maxLength),
    };
  }

  if (matchesExactOrSuffix(key, ['venue', 'location'])) {
    return {
      confidence: 'high',
      source: 'heuristic',
      reason: 'venue / location name',
      generate: ({ faker, attempt }) => {
        const template = faker.helpers.arrayElement(VENUE_TEMPLATES);
        return applyUniqueSalt(template(faker.location.city()), attempt, ' ', maxLength);
      },
    };
  }

  return undefined;
}
