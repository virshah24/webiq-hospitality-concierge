# Haven & Pine resort concierge

Local customer prototype using Microsoft WebIQ Auto for live weather evidence.
Resort brands are fictional; destinations are real. No bookings are placed.

## Run (Windows, Node.js 22+)

From this folder:

```powershell
.\start.ps1
```

Enter a **rotated** WebIQ key at the hidden prompt. It is passed to the Node process
through an environment variable, not stored in a source file or sent to the browser.
Open http://127.0.0.1:4317. Stop with Ctrl+C.

Alternatively, supply `WEBIQ_API_KEY` through your environment or a local, gitignored
`.env` file and run `npm start`. The launcher prompts if the process environment has
no key. Optional `PORT` defaults to 4317. No package installation is necessary.

## Demo

1. Choose a resort preset, enter another city (for example `Miami, FL` or
   `London, UK`), or mention a city in your question (`weather in Honolulu, HI`).
   An explicit city field overrides the question; otherwise a recognized city
   mention overrides the resort preset. Unclear matches require a location choice.
2. Select golf or dining and dates (up to 7 days within the next 14).
3. Use “Rest of this week” or “This weekend,” or enter dates explicitly.
4. Ask a question. Inspect the returned forecast, rule-based advice, citations,
   freshness caveats, and retrieved web context.

The explicit date controls determine the evaluation window in the resolved city's
local time; natural-language dates do not override them. Location extraction
recognizes phrases such as `in`, `near`, and `weather for`; use the explicit city
field for other phrasing. A weather query containing the resolved city, selected
activity, and dates is sent to WebIQ, not the original question with potentially
conflicting location text. This is not a general-purpose chatbot or LLM
answer-synthesis integration.

## Evidence and limits

- Calls `POST https://api.microsoft.ai/v3/auto`, `mode: lite`,
  `safeSearch: strict`, `responseFilter: ["weather", "web"]`, with resort coordinates.
- If that mixed lookup returns no matching forecast for the selected dates, makes
  one focused weather-only lookup   without the activity text.
  Both calls share a 35-second timeout. The interface discloses the extra lookup;
  empty results remain unknown and upstream errors remain explicit. This recovery
  can use a second billable WebIQ request.
- Parses documented `results[].evidence` and result-scoped citations, including
  `structured/weather`, `forecastedWeather`, and temperature units.
- Does not substitute simulated weather, missing measurements, or text snippets
  for structured forecast values. Missing days remain explicitly unknown.
- Conservative rules: precipitation probability >=40% favors indoors/deferral;
  daily highs outside 55–95°F trigger caution; dining overnight lows below 60°F
  trigger caution. These are demo heuristics, not operational resort policies.
- Day/night aggregates are not hourly lesson or dinner conditions. Wind, daylight,
  terrace heaters, actual course conditions, availability, and booking rules must
  be confirmed by staff. Alerts are applied conservatively across the date window.
- A source observation timestamp is not a forecast issuance timestamp. Missing
  timestamps are disclosed; observations older than 12 hours suppress a positive
  overall recommendation. No booking or safety guarantee is made.
- Custom cities are resolved through Open-Meteo Geocoding (GeoNames data), including
  state/country disambiguation, trusted coordinates, and IANA time zones. Only the
  extracted/entered city is sent to that service, never the API key or full question.
  Location matches are shown explicitly. Failed lookups do not use the former
  resort as a fallback. Geocoding adds up to 10 seconds before the weather lookup.
- Weather evidence availability still depends on WebIQ's coverage; resolving a
  city does not guarantee a forecast.
- API failures are explicit. The interface does not claim successful results when
  authentication, connectivity, or schema validation fails.

## Local prototype boundary

The server binds to loopback only, checks Host/Origin, limits request size, does not
log guest questions or credentials, and renders evidence as text rather than HTML.
It is **not production-ready**: before hosting, add authentication, per-user rate
limits, secret management, appropriate privacy/retention policies, monitoring, and
resort policy/booking-system integration. Generated weather queries are sent to
Microsoft WebIQ and custom city names to Open-Meteo Geocoding; do not enter personal
guest information.

API reference: https://learn.microsoft.com/en-us/web-iq/reference/auto

## Verification

```powershell
npm test
```

Tests use synthetic fixtures and mocked WebIQ responses, never live credentials.
