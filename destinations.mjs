import { randomUUID } from 'node:crypto';
import { resorts } from './concierge.mjs';

const normalize = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const stateNames = Object.fromEntries(
  'AL:Alabama|AK:Alaska|AZ:Arizona|AR:Arkansas|CA:California|CO:Colorado|CT:Connecticut|DE:Delaware|FL:Florida|GA:Georgia|HI:Hawaii|ID:Idaho|IL:Illinois|IN:Indiana|IA:Iowa|KS:Kansas|KY:Kentucky|LA:Louisiana|ME:Maine|MD:Maryland|MA:Massachusetts|MI:Michigan|MN:Minnesota|MS:Mississippi|MO:Missouri|MT:Montana|NE:Nebraska|NV:Nevada|NH:New Hampshire|NJ:New Jersey|NM:New Mexico|NY:New York|NC:North Carolina|ND:North Dakota|OH:Ohio|OK:Oklahoma|OR:Oregon|PA:Pennsylvania|RI:Rhode Island|SC:South Carolina|SD:South Dakota|TN:Tennessee|TX:Texas|UT:Utah|VT:Vermont|VA:Virginia|WA:Washington|WV:West Virginia|WI:Wisconsin|WY:Wyoming|DC:District of Columbia'
    .split('|').map(pair => pair.split(':'))
);

export class DestinationError extends Error {
  constructor(message, status = 400, choices = []) {
    super(message);
    this.name = 'DestinationError';
    this.status = status;
    this.choices = choices;
  }
}

export function cityFromQuestion(question) {
  const weatherMentions = [...question.matchAll(/\bweather\s+(?:in|for|around)\s+([^?!;\n]{2,160})/gi)];
  const mentions = weatherMentions.length ? weatherMentions : [...question.matchAll(/\b(?:in|near|around)\s+([^?!;\n]{2,160})/gi)];
  if (!mentions.length) return null;
  const city = mentions.at(-1)[1]
    .split(/\s+(?:this|next|later|tomorrow|today|during|considering|with|for|at|on|when|based|given)\b/i)[0]
    .replace(/[.,\s]+$/, '').trim();
  if (!city || /^(?:the|a|an|my|our|advance|general|case)\b/i.test(city) ||
      !/^[\p{L}\p{M}][\p{L}\p{M}\s,.'’-]{0,99}$/u.test(city)) return null;
  return city;
}

export function createDestinationResolver(fetchImpl = fetch) {
  const cache = new Map();
  return async input => {
    if (input.destinationId) {
      const cached = cache.get(input.destinationId);
      if (!cached || cached.expiresAt < Date.now()) {
        throw new DestinationError('Your city selection expired. Submit again to resolve the city.', 410);
      }
      return cached.destination;
    }
    if (input.customCity !== undefined && (typeof input.customCity !== 'string' || input.customCity.length > 100)) {
      throw new DestinationError('Enter a city name of up to 100 characters.');
    }
    const selected = resorts.find(item => item.id === input.resortId);
    const city = input.customCity?.trim() || cityFromQuestion(input.question);
    if (!city) {
      if (!selected) throw new DestinationError('Choose a resort or enter a city.');
      return selected;
    }
    const parts = city.split(',').map(part => part.trim()).filter(Boolean);
    const known = resorts.find(item => normalize(item.city) === normalize(city));
    if (known) return known;
    if (selected && parts.length === 1 && normalize(selected.city.split(',')[0]) === normalize(city)) return selected;
    if (parts.length > 3 || !/^[\p{L}\p{M}\s,.'’-]+$/u.test(city)) {
      throw new DestinationError('Enter one city, optionally followed by a state and country.');
    }
    const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
    url.search = new URLSearchParams({ name: parts[0], count: '100', language: 'en', format: 'json' }).toString();
    let response;
    try {
      response = await fetchImpl(url.href, { signal: AbortSignal.timeout(10000) });
    } catch (error) {
      console.error('City lookup connection failed:', error.name);
      throw new DestinationError('The city lookup service could not be reached. Please try again.', 502);
    }
    if (!response.ok) throw new DestinationError(`City lookup returned HTTP ${response.status}. Please try again.`, 502);
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      console.error('City lookup response failed:', error.name);
      throw new DestinationError('The city lookup service returned an invalid response.', 502);
    }
    if (!payload || typeof payload !== 'object' || (payload.results !== undefined && !Array.isArray(payload.results))) {
      throw new DestinationError('The city lookup service returned an unexpected response.', 502);
    }
    let matches = (payload.results ?? []).filter(place => {
      if (!place || typeof place.name !== 'string' || !place.name.trim() || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude) ||
          Math.abs(place.latitude) > 90 || Math.abs(place.longitude) > 180 || typeof place.timezone !== 'string') return false;
      try { new Intl.DateTimeFormat('en', { timeZone: place.timezone }); } catch { return false; }
      return parts.slice(1).every(qualifier => {
        const code = qualifier.toUpperCase();
        const fields = [place.admin1, place.admin2, place.country, place.country_code].filter(value => typeof value === 'string').map(normalize);
        if (fields.includes(normalize(qualifier))) return true;
        if (place.country_code === 'US' && stateNames[code] && normalize(place.admin1 ?? '') === normalize(stateNames[code])) return true;
        return ({ UK: 'GB', USA: 'US' })[code] === place.country_code;
      });
    });
    if (!matches.length) throw new DestinationError(`Could not resolve "${city}". Add the full state or country name and try again.`);
    const exact = matches.filter(place => normalize(place.name) === normalize(parts[0]));
    if (exact.length) matches = exact;
    const choices = matches.slice(0, 10).map(place => {
      const destination = {
        id: `city-${randomUUID()}`, name: 'Custom destination',
        city: [place.name, place.admin1, place.country].filter(Boolean).join(', '),
        cityName: place.name, latitude: place.latitude, longitude: place.longitude, timeZone: place.timezone
      };
      cache.set(destination.id, { destination, expiresAt: Date.now() + 30 * 60 * 1000 });
      return destination;
    });
    for (const [id, entry] of cache) if (entry.expiresAt < Date.now()) cache.delete(id);
    while (cache.size > 200) cache.delete(cache.keys().next().value);
    if (choices.length > 1 || !exact.length) throw new DestinationError(`Choose the location you mean by "${city}".${matches.length > 10 ? ' Showing the first 10; add a state or country to narrow the results.' : ''}`, 409, choices);
    return choices[0];
  };
}
