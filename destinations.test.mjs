import test from 'node:test';
import assert from 'node:assert/strict';
import { createDestinationResolver, cityFromQuestion, DestinationError } from './destinations.mjs';
import { validateInput, buildAdvice } from './concierge.mjs';

const miami = { name: 'Miami', admin1: 'Florida', country: 'United States', country_code: 'US', latitude: 25.77, longitude: -80.19, timezone: 'America/New_York' };
const london = { name: 'London', admin1: 'England', country: 'United Kingdom', country_code: 'GB', latitude: 51.51, longitude: -0.13, timezone: 'Europe/London' };
const raw = { resortId: 'orlando', question: 'Should we book dinner outside?', activity: 'dining', startDate: '2026-12-11', endDate: '2026-12-12' };
const geocoder = places => async url => {
  assert.equal(new URL(url).hostname, 'geocoding-api.open-meteo.com');
  return Response.json({ results: places });
};

test('extracts city mentions from guest questions without treating generic phrases as destinations', () => {
  const examples = [
    ['Should I book golf lessons considering the weather in Miami, FL?', 'Miami, FL'],
    ['Should we dine outside in London, UK this weekend?', 'London, UK'],
    ['Should we book dinner near San José, Costa Rica?', 'San José, Costa Rica'],
    ['In the resort, what is the weather in Chicago, IL?', 'Chicago, IL'],
    ['What is the weather for Honolulu, HI tomorrow?', 'Honolulu, HI'],
    ['Should we book in advance?', null],
    ['Should we dine outside?', null]
  ];
  for (const [question, expected] of examples) assert.equal(cityFromQuestion(question), expected);
});
test('a city in the question overrides the preset, with coordinates and local time zone', async () => {
  const resolve = createDestinationResolver(geocoder([miami]));
  const destination = await resolve({ ...raw, question: 'Should we dine outside in Miami, FL?' });
  assert.match(destination.id, /^city-/);
  assert.equal(destination.latitude, miami.latitude);
  assert.equal(destination.timeZone, 'America/New_York');
  assert.match(destination.city, /Miami, Florida/);
});
test('explicit custom city wins over question city and US/UK qualifiers resolve correctly', async () => {
  const resolve = createDestinationResolver(geocoder([london, { ...london, admin1: 'Ontario', country: 'Canada', country_code: 'CA' }]));
  const destination = await resolve({ ...raw, customCity: 'London, UK', question: 'Weather in Miami, FL?' });
  assert.equal(destination.timeZone, 'Europe/London');
  assert.equal(destination.latitude, london.latitude);
});
test('ambiguous and fuzzy city matches require selection, then reuse a trusted cached destination', async () => {
  let calls = 0;
  const resolve = createDestinationResolver(async () => { calls++; return Response.json({ results: [miami, { ...miami, admin1: 'Oklahoma' }] }); });
  let choices;
  await assert.rejects(resolve({ ...raw, customCity: 'Miami' }), error => {
    assert.ok(error instanceof DestinationError);
    assert.equal(error.status, 409);
    choices = error.choices;
    return true;
  });
  const chosen = await resolve({ ...raw, destinationId: choices[1].id });
  assert.match(chosen.city, /Oklahoma/);
  assert.equal(calls, 1);
  await assert.rejects(resolve({ ...raw, destinationId: 'forged-id' }), /expired/);
  await assert.rejects(createDestinationResolver(geocoder([miami]))({ ...raw, customCity: 'Maimi, FL' }), error => error.status === 409);
});
test('unresolved, wrong-region and failed lookups never fall back to the preset', async () => {
  await assert.rejects(createDestinationResolver(geocoder([]))({ ...raw, customCity: 'Notarealcity' }), /Could not resolve/);
  await assert.rejects(createDestinationResolver(geocoder([miami]))({ ...raw, customCity: 'Miami, CA' }), /Could not resolve/);
  await assert.rejects(createDestinationResolver(async () => new Response('', { status: 503 }))({ ...raw, customCity: 'Miami' }), error => error.status === 502);
  await assert.rejects(createDestinationResolver(geocoder([{ ...miami, timezone: 'not-a-timezone' }]))({ ...raw, customCity: 'Miami' }), /Could not resolve/);
});
test('resolved city time zone governs date validation, not the former resort or UTC date', () => {
  const destination = { ...miami, city: 'Tokyo, Japan', timeZone: 'Asia/Tokyo' };
  const now = new Date('2026-12-10T20:00:00Z');
  assert.throws(() => validateInput({ ...raw, startDate: '2026-12-10' }, now, destination), /2026-12-11/);
  assert.equal(validateInput(raw, now, destination).today, '2026-12-11');
});
test('custom city matching handles diacritics without accepting a different city', () => {
  const input = { ...raw, resort: { city: 'San José, Costa Rica', cityName: 'San José' } };
  const data = { results: [{ evidence: { type: 'structured/weather', content: { location: 'San Jose, Costa Rica', forecastedWeather: [] } } }] };
  assert.equal(buildAdvice(data, input).weatherReturned, true);
  data.results[0].evidence.content.location = 'San Josecito, Costa Rica';
  assert.equal(buildAdvice(data, input).weatherReturned, false);
});
