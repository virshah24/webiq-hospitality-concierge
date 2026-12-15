import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resorts, validateInput, buildAdvice, localDate } from './concierge.mjs';
import { createServer } from './server.mjs';

const now = new Date('2026-12-10T20:00:00Z');
const input = {
  resortId: 'alpharetta', resort: resorts[0], activity: 'golf',
  question: 'Should I take a golf lesson?', startDate: '2026-12-11', endDate: '2026-12-12'
};
function fixture(overrides = {}, units = { temperature: 'F' }) {
  return { results: [{
    evidence: { type: 'structured/weather', content: {
      location: 'Alpharetta, Georgia', units, currentWeather: { observedAt: now.toISOString() },
      forecastedWeather: [
        { validDate: '2026-12-11', condition: 'Sunny', temperatureHigh: 72, temperatureLow: 62, precipitationChance: 10, ...overrides },
        { validDate: '2026-12-12', condition: 'Rain', temperatureHigh: 68, temperatureLow: 61, precipitationChance: 70 }
      ]
    } },
    citations: [{ title: 'Test-only weather fixture', url: 'https://example.com/weather' }]
  }] };
}
test('compares selected dates, avoids wet day, and keeps citations scoped to weather', () => {
  const data = fixture();
  data.results.push({ evidence: { type: 'text', content: 'Untrusted web context' }, citations: [{ url: 'https://example.com/unrelated' }] });
  const advice = buildAdvice(data, input, now);
  assert.equal(advice.days[0].status, 'favorable');
  assert.equal(advice.days[1].status, 'avoid');
  assert.match(advice.summary, /2026-12-11/);
  assert.doesNotMatch(advice.summary, /2026-12-12/);
  assert.equal(advice.citations.length, 1);
  assert.equal(advice.context.length, 1);
});
test('missing forecast days, rain, and unsupported temperature units do not imply favorable weather', () => {
  const data = fixture({ precipitationChance: undefined });
  data.results[0].evidence.content.forecastedWeather.pop();
  const advice = buildAdvice(data, input, now);
  assert.deepEqual(advice.days.map(day => day.status), ['unknown', 'unknown']);
  assert.equal(advice.days[0].rain, null);
  assert.equal(buildAdvice(fixture({}, { temperature: 'K' }), input, now).days[0].high, null);
  assert.equal(buildAdvice(fixture({ precipitationChance: '0' }), input, now).days[0].rain, null);
});
test('converts Celsius and uses nighttime rain for dinner with explicit hourly caveat', () => {
  const data = fixture({ temperatureHigh: 23, temperatureLow: 18, night: { precipitationChance: 80, condition: 'Rain' } }, { temperature: 'C' });
  const advice = buildAdvice(data, { ...input, activity: 'dining' }, now);
  assert.equal(Math.round(advice.days[0].high), 73);
  assert.equal(advice.days[0].rain, 80);
  assert.equal(advice.days[0].status, 'avoid');
  assert.ok(advice.days[0].reasons.some(reason => /dinner time/.test(reason)));
});
test('threshold precipitation and cold dinner trigger conservative guidance', () => {
  assert.equal(buildAdvice(fixture({ precipitationChance: 40 }), input, now).days[0].status, 'avoid');
  assert.equal(buildAdvice(fixture({ temperatureLow: 59 }), { ...input, activity: 'dining' }, now).days[0].status, 'caution');
});
test('hazards and active alerts suppress outdoor recommendations; expired alerts do not', () => {
  assert.equal(buildAdvice(fixture({ condition: 'Thunderstorms' }), input, now).days[0].status, 'avoid');
  const data = fixture();
  data.results[0].evidence.content.alerts = [{ name: 'Wind', severity: 'Warning', expiresAt: '2026-12-12T23:00:00Z' }];
  assert.match(buildAdvice(data, input, now).title, /alerts/);
  data.results[0].evidence.content.alerts[0].status = 'Expired';
  assert.equal(buildAdvice(data, input, now).days[0].status, 'favorable');
});
test('stale or absent observation times are disclosed rather than presented as current', () => {
  const data = fixture();
  data.results[0].evidence.content.currentWeather.observedAt = '2026-12-08T20:00:00Z';
  assert.equal(buildAdvice(data, input, now).freshness, 'stale');
  assert.match(buildAdvice(data, input, now).title, /Refresh/);
  delete data.results[0].evidence.content.currentWeather;
  assert.equal(buildAdvice(data, input, now).freshness, 'unverified');
});
test('wrong-location weather and unsafe citation URLs cannot become supporting weather evidence', () => {
  const data = fixture();
  data.results[0].citations.push({ url: 'javascript:alert(1)' });
  assert.equal(buildAdvice(data, input, now).citations.length, 1);
  data.results[0].evidence.content.location = 'Orlando, Florida';
  const advice = buildAdvice(data, input, now);
  assert.equal(advice.weatherReturned, false);
  assert.ok(advice.days.every(day => day.status === 'unknown'));
});
test('validates real calendar dates, range, question length, and destination-local date', () => {
  assert.equal(validateInput(input, now).resort.id, 'alpharetta');
  for (const changes of [
    { startDate: '2026-02-30' }, { startDate: '2026-12-09' }, { endDate: '2026-12-10' },
    { endDate: '2026-12-18' }, { endDate: '2026-12-25' }, { question: 'x'.repeat(501) }, { resortId: 'unknown' }
  ]) assert.throws(() => validateInput({ ...input, ...changes }, now));
  assert.equal(localDate('America/Phoenix', new Date('2026-12-11T02:00:00Z')), '2026-12-10');
});

async function withServer(options, run) {
  const server = createServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  try { await run(url); } finally { await new Promise(resolve => server.close(resolve)); }
}
function liveInput() {
  const date = localDate(resorts[0].timeZone);
  return { resortId: 'alpharetta', activity: 'golf', question: 'Golf weather?', startDate: date, endDate: date };
}
const request = (url, body, headers = {}) => fetch(url + '/api/concierge', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
});
test('backend keeps credential server-side and sends the documented WebIQ request', async () => {
  let calls = 0;
  let signal;
  await withServer({ apiKey: 'test-only-not-a-real-key', fetchImpl: async (url, options) => {
    assert.equal(url, 'https://api.microsoft.ai/v3/auto');
    assert.equal(options.headers['x-apikey'], 'test-only-not-a-real-key');
    const body = JSON.parse(options.body);
    assert.deepEqual(body.responseFilter, calls++ === 0 ? ['weather', 'web'] : ['weather']);
    if (signal) assert.equal(options.signal, signal);
    signal = options.signal;
    assert.equal(body.location, 'lat:34.0754;long:-84.2941');
    assert.match(body.query, new RegExp(liveInput().startDate));
    return Response.json({ results: [] });
  } }, async url => {
    const status = await (await fetch(url + '/api/status')).text();
    assert.doesNotMatch(status, /test-only/);
    const response = await request(url, liveInput());
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.weatherReturned, false);
    assert.equal(data.weatherLookupRetried, true);
    assert.equal(calls, 2);
    assert.equal((await request(url, liveInput(), { origin: 'https://unrelated.example' })).status, 403);
  });
});
test('backend recovers omitted weather with one focused lookup and preserves scoped citations', async () => {
  let calls = 0;
  await withServer({ apiKey: 'test', fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body);
    if (++calls === 1) return Response.json({
      results: [{ evidence: { type: 'text', content: 'General golf context' }, citations: [{ url: 'https://example.com/golf' }] }]
    });
    assert.deepEqual(body.responseFilter, ['weather']);
    assert.match(body.query, /^Alpharetta, GA weather forecast/);
    assert.doesNotMatch(body.query, /golf|Guest question/i);
    const data = fixture();
    data.results[0].evidence.content.forecastedWeather[0].validDate = liveInput().startDate;
    return Response.json(data);
  } }, async url => {
    const response = await request(url, liveInput());
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.weatherReturned, true);
    assert.equal(data.weatherLookupRetried, true);
    assert.equal(data.citations[0].url, 'https://example.com/weather');
    assert.equal(data.context[0].text, 'General golf context');
    assert.equal(calls, 2);
  });
});
test('backend does not retry usable forecasts, but does retry current-only or wrong-location weather', async () => {
  for (const firstResult of ['forecast', 'current-only', 'wrong-location']) {
    let calls = 0;
    await withServer({ apiKey: 'test', fetchImpl: async () => {
      const data = fixture();
      const weather = data.results[0].evidence.content;
      weather.forecastedWeather[0].validDate = liveInput().startDate;
      if (++calls === 1 && firstResult === 'current-only') delete weather.forecastedWeather;
      if (calls === 1 && firstResult === 'wrong-location') weather.location = 'Orlando, Florida';
      return Response.json(data);
    } }, async url => {
      const data = await (await request(url, liveInput())).json();
      assert.equal(data.weatherReturned, true);
      assert.equal(data.weatherLookupRetried, firstResult !== 'forecast');
      assert.equal(calls, firstResult === 'forecast' ? 1 : 2);
    });
  }
});
test('a failed focused lookup is an explicit error, not a successful forecast', async () => {
  let calls = 0;
  await withServer({ apiKey: 'test', fetchImpl: async () => ++calls === 1
    ? Response.json({ results: [] }) : new Response('', { status: 429 }) }, async url => {
    const response = await request(url, liveInput());
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /rate limit/);
    assert.equal(calls, 2);
  });
});
test('backend uses a manually mentioned city rather than the preset coordinates', async () => {
  const calls = [];
  await withServer({ apiKey: 'test', fetchImpl: async (url, options) => {
    calls.push(url);
    if (new URL(url).hostname === 'geocoding-api.open-meteo.com') {
      assert.equal(options.headers, undefined);
      return Response.json({ results: [{
        name: 'Miami', admin1: 'Florida', country: 'United States', country_code: 'US',
        latitude: 25.77, longitude: -80.19, timezone: 'America/New_York'
      }] });
    }
    const body = JSON.parse(options.body);
    assert.equal(body.location, 'lat:25.77;long:-80.19');
    assert.match(body.query, /Miami, Florida/);
    assert.doesNotMatch(body.query, /Alpharetta|Guest question/);
    const data = fixture();
    data.results[0].evidence.content.location = 'Miami, Florida';
    data.results[0].evidence.content.forecastedWeather[0].validDate = liveInput().startDate;
    return Response.json(data);
  } }, async url => {
    const response = await request(url, { ...liveInput(), question: 'Should I book golf in Miami, FL?' });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.weatherReturned, true);
    assert.equal(data.location, 'Miami, Florida');
    assert.equal(calls.length, 2);
    const explicit = await request(url, { ...liveInput(), customCity: 'Miami, FL', question: 'Weather in Alpharetta, GA?' });
    assert.equal(explicit.status, 200);
    assert.equal((await explicit.json()).location, 'Miami, Florida');
    assert.equal(calls.length, 4);
  });
});
test('backend reports missing credentials, invalid inputs, upstream auth errors and schema failures', async () => {
  await withServer({ apiKey: '' }, async url => {
    assert.equal((await request(url, liveInput())).status, 503);
  });
  await withServer({ apiKey: 'test', fetchImpl: async () => new Response('', { status: 401 }) }, async url => {
    assert.equal((await request(url, { ...liveInput(), question: '' })).status, 400);
    const response = await request(url, liveInput());
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /credential/);
  });
  await withServer({ apiKey: 'test', fetchImpl: async () => Response.json({ answer: 'unexpected' }) }, async url => {
    assert.equal((await request(url, liveInput())).status, 502);
  });
});
