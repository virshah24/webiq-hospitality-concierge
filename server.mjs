import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resorts, validateFields, validateInput, buildAdvice, localDate } from './concierge.mjs';
import { createDestinationResolver, DestinationError } from './destinations.mjs';

const html = await readFile(new URL('./index.html', import.meta.url));
export function createServer({ apiKey = process.env.WEBIQ_API_KEY, fetchImpl = fetch } = {}) {
  let busy = false;
  const resolveDestination = createDestinationResolver(fetchImpl);
  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    const allowedHosts = [`127.0.0.1:${serverPort(req)}`, `localhost:${serverPort(req)}`];
    if (!allowedHosts.includes(req.headers.host)) return send(403, { error: 'Local requests only.' });
    if (req.headers.origin && ![`http://${req.headers.host}`].includes(req.headers.origin)) return send(403, { error: 'Cross-origin requests are not allowed.' });
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (req.method === 'GET' && req.url === '/api/status') return send(200, {
      configured: Boolean(apiKey?.trim()), resorts: resorts.map(resort => ({ ...resort, today: localDate(resort.timeZone) }))
    });
    if (req.method !== 'POST' || req.url !== '/api/concierge') return send(404, { error: 'Not found.' });
    if (!apiKey?.trim()) return send(503, { error: 'WebIQ is not connected. Stop the server and run .\\start.ps1 to enter a rotated API key securely.' });
    if (busy) return send(429, { error: 'Another weather request is running. Please wait and try again.' });
    let body = '';
    try {
      for await (const chunk of req) {
        body += chunk.toString();
        if (Buffer.byteLength(body) > 8192) return send(413, { error: 'Request is too large.' });
      }
    } catch (error) {
      console.error('Request read failed:', error.code ?? error.name);
      return send(400, { error: 'Could not read the request.' });
    }
    let rawInput;
    try {
      rawInput = JSON.parse(body);
      validateFields(rawInput);
    } catch (error) {
      return send(400, { error: error instanceof SyntaxError ? 'Request must be valid JSON.' : error.message });
    }
    busy = true;
    try {
      const destination = await resolveDestination(rawInput);
      let input;
      try {
        input = validateInput(rawInput, new Date(), destination);
      } catch (error) {
        return send(400, { error: error.message, destination: { ...destination, today: localDate(destination.timeZone) } });
      }
      const lookups = [
        {
          query: `Weather forecast for ${input.resort.city}, ${input.startDate} through ${input.endDate}, for ${input.activity === 'golf' ? 'outdoor golf lessons' : 'outdoor dinner'}. Include daily and hourly temperature, precipitation probability, wind, and weather alerts.`,
          responseFilter: ['weather', 'web']
        },
        {
          query: `${input.resort.city} weather forecast ${input.startDate} through ${input.endDate}`,
          responseFilter: ['weather']
        }
      ];
      const signal = AbortSignal.timeout(35000);
      let initialResults = [];
      for (const [index, lookup] of lookups.entries()) {
        const upstream = await fetchImpl('https://api.microsoft.ai/v3/auto', {
          method: 'POST',
          headers: { 'x-apikey': apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({
            ...lookup, language: 'en', region: 'US', mode: 'lite', safeSearch: 'strict',
            location: `lat:${input.resort.latitude};long:${input.resort.longitude}`,
            maxResponseLength: 30000, maxCitations: 5
          }),
          signal
        });
        if (!upstream.ok) {
          console.error('WebIQ request failed:', upstream.status);
          const error = [401, 403].includes(upstream.status)
            ? 'WebIQ rejected the credential or its access permissions. Check your key and AppID access.'
            : upstream.status === 429 ? 'WebIQ rate limit reached. Wait before retrying.'
              : `WebIQ returned HTTP ${upstream.status}. No recommendation was generated.`;
          return send(502, { error });
        }
        const payload = await upstream.json();
        if (!Array.isArray(payload?.results)) return send(502, { error: 'WebIQ returned an unexpected response schema. No recommendation was generated.' });
        const advice = buildAdvice({ ...payload, results: [...payload.results, ...initialResults] }, input);
        if (advice.forecastReturned || index === lookups.length - 1) {
          return send(200, { ...advice, weatherLookupRetried: index > 0,
            destination: { ...destination, today: localDate(destination.timeZone) } });
        }
        console.warn('WebIQ returned no matching forecast; requesting a focused weather lookup.');
        initialResults = payload.results;
      }
    } catch (error) {
      if (error instanceof DestinationError) return send(error.status, { error: error.message, destinations: error.choices });
      console.error('WebIQ connection failed:', error.name);
      return send(502, { error: ['TimeoutError', 'AbortError'].includes(error.name)
        ? 'WebIQ took too long to respond. Please retry.'
        : 'Could not read a valid response from WebIQ. Check connectivity and try again.' });
    } finally {
      busy = false;
    }
  });
}
function serverPort(req) { return req.socket.localPort; }
