export const resorts = [
  { id: 'alpharetta', name: 'Haven & Pine', city: 'Alpharetta, GA', latitude: 34.0754, longitude: -84.2941, timeZone: 'America/New_York' },
  { id: 'scottsdale', name: 'Solstice Desert Lodge', city: 'Scottsdale, AZ', latitude: 33.4942, longitude: -111.9261, timeZone: 'America/Phoenix' },
  { id: 'orlando', name: 'Palmetto Gardens', city: 'Orlando, FL', latitude: 28.5383, longitude: -81.3792, timeZone: 'America/New_York' }
];

export function localDate(timeZone, date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function addDays(date, count) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T12:00:00Z`)) &&
    new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
}

export function validateFields(input) {
  if (typeof input?.question !== 'string' || !input.question.trim() || input.question.length > 500) {
    throw new Error('Enter a question of 1–500 characters.');
  }
  if (!['golf', 'dining'].includes(input.activity)) throw new Error('Choose golf or dining.');
  if (!validDate(input.startDate) || !validDate(input.endDate) ||
      input.endDate < input.startDate || input.endDate > addDays(input.startDate, 6)) {
    throw new Error('Choose a date range of 1–7 days in chronological order.');
  }
}

export function validateInput(input, now = new Date(), resolvedDestination) {
  validateFields(input);
  const resort = resolvedDestination ?? resorts.find(item => item.id === input.resortId);
  if (!resort) throw new Error('Choose a listed resort or resolve a custom city.');
  const today = localDate(resort.timeZone, now);
  if (input.startDate < today || input.endDate > addDays(today, 14)) {
    throw new Error(`Choose dates from ${today} through ${addDays(today, 14)} in ${resort.city}'s local time.`);
  }
  return { ...input, question: input.question.trim(), resort, today };
}

const numeric = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const probability = value => numeric(value) !== null && value >= 0 && value <= 100 ? value : null;
function fahrenheit(value, unit) {
  const number = numeric(value);
  if (number === null) return null;
  if (/^(°?F|fahrenheit)$/i.test(unit ?? '')) return number;
  if (/^(°?C|celsius)$/i.test(unit ?? '')) return number * 9 / 5 + 32;
  return null;
}

export function safeUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function citationsFor(result) {
  return (Array.isArray(result.citations) ? result.citations : [])
    .filter(item => item && !item.isAdult && safeUrl(item.url))
    .map(item => ({ title: item.title || item.source || 'Weather source', url: safeUrl(item.url), observedAt: item.observedAt || null }));
}

function assessDay(day, units, activity, alertPresent) {
  const segment = activity === 'dining' ? day.night : day.day;
  const condition = typeof segment?.condition === 'string' ? segment.condition : (typeof day.condition === 'string' ? day.condition : 'Conditions unavailable');
  const rain = probability(segment?.precipitationChance) ?? probability(day.precipitationChance);
  const high = fahrenheit(day.temperatureHigh, units?.temperature);
  const low = fahrenheit(day.temperatureLow, units?.temperature);
  const reasons = [];
  let status = 'favorable';
  if (alertPresent || /thunder|lightning|tornado|hurricane|blizzard|freezing rain/i.test(condition)) {
    status = 'avoid';
    reasons.push('Weather hazard: check official guidance and resort staff before outdoor plans.');
  }
  if (rain !== null && rain >= 40) {
    status = 'avoid';
    reasons.push(`${rain}% precipitation chance${segment?.precipitationChance !== undefined ? (activity === 'dining' ? ' overnight' : ' during the day') : ' for the day'}.`);
  }
  if (high !== null && (high < 55 || high > 95)) {
    if (status !== 'avoid') status = 'caution';
    reasons.push(`Daily high of ${Math.round(high)}°F may make outdoor plans uncomfortable.`);
  }
  if (activity === 'dining' && low !== null && low < 60) {
    if (status !== 'avoid') status = 'caution';
    reasons.push(`Overnight low of ${Math.round(low)}°F: request heaters or choose indoors.`);
  }
  if (rain === null || high === null || (activity === 'dining' && low === null)) {
    if (status !== 'avoid') status = 'unknown';
    reasons.push('Key forecast measurements are missing; an outdoor recommendation is not confirmed.');
  }
  if (!reasons.length) reasons.push('Daily forecast looks suitable for tentative outdoor plans.');
  if (activity === 'dining') reasons.push('Daily/overnight values do not confirm conditions at dinner time.');
  else reasons.push('Confirm lesson-time wind, daylight, and course conditions with the golf desk.');
  return { date: day.validDate.slice(0, 10), condition, high, low, rain, status, reasons };
}

export function buildAdvice(payload, input, now = new Date()) {
  const results = Array.isArray(payload?.results) ? payload.results : [];
  const normalizeCity = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const city = normalizeCity(input.resort.cityName ?? input.resort.city.split(',')[0]);
  const weatherResult = results.find(item => item?.evidence?.type === 'structured/weather' &&
    typeof item.evidence.content?.location === 'string' && (` ${normalizeCity(item.evidence.content.location)} `).includes(` ${city} `));
  const weather = weatherResult?.evidence.content;
  const sourceObservedAt = weather?.currentWeather?.observedAt ?? citationsFor(weatherResult ?? {})[0]?.observedAt;
  const observedTime = typeof sourceObservedAt === 'string' ? Date.parse(sourceObservedAt) : NaN;
  const freshness = !Number.isFinite(observedTime) ? 'unverified' : (now.getTime() - observedTime > 12 * 60 * 60 * 1000 || observedTime > now.getTime() + 60 * 60 * 1000 ? 'stale' : 'recent');
  const alerts = (Array.isArray(weather?.alerts) ? weather.alerts : []).filter(alert => {
    if (!alert || /expired|cancelled|canceled/i.test(alert.status ?? '')) return false;
    const expires = Date.parse(alert.expiresAt);
    const effective = Date.parse(alert.effectiveAt);
    return (!Number.isFinite(expires) || expires >= Date.parse(`${input.startDate}T00:00:00Z`)) &&
      (!Number.isFinite(effective) || effective <= Date.parse(`${addDays(input.endDate, 1)}T12:00:00Z`));
  }).map(alert => ({
    name: String(alert.name || 'Weather alert'), severity: String(alert.severity || 'Check guidance'),
    description: String(alert.safetyGuidance || alert.description || 'Consult official guidance and resort staff.'),
    url: safeUrl(alert.url)
  }));
  const byDate = new Map();
  for (const day of Array.isArray(weather?.forecastedWeather) ? weather.forecastedWeather : []) {
    if (typeof day?.validDate !== 'string' || !validDate(day.validDate.slice(0, 10))) continue;
    const date = day.validDate.slice(0, 10);
    if (date >= input.startDate && date <= input.endDate) byDate.set(date, day);
  }
  const days = [];
  for (let date = input.startDate; date <= input.endDate; date = addDays(date, 1)) {
    const day = byDate.get(date);
    days.push(day ? assessDay(day, weather.units, input.activity, alerts.length > 0) : {
      date, condition: 'Forecast not returned', high: null, low: null, rain: null,
      status: 'unknown', reasons: ['No forecast evidence for this date. Do not assume clear weather.']
    });
  }
  const favorable = days.filter(day => day.status === 'favorable');
  let title = input.activity === 'dining' ? 'Keep an indoor table as your fallback.' : 'Keep your lesson plans flexible.';
  let summary = 'The returned evidence does not establish a suitable outdoor window. Confirm closer to your visit.';
  if (alerts.length) {
    title = 'Check weather alerts before outdoor plans.';
    summary = 'Potentially relevant weather alerts were returned. Confirm their timing and location with the issuing authority and resort staff.';
  } else if (freshness === 'stale') {
    title = 'Refresh the weather before deciding.';
    summary = 'The source observation is more than 12 hours old or has an inconsistent timestamp. Treat the forecast as provisional.';
  } else if (favorable.length) {
    const labels = favorable.map(day => day.date).join(', ');
    title = input.activity === 'dining' ? 'Outdoor dining looks possible—with a backup.' : 'There is a promising window for golf.';
    summary = input.activity === 'dining'
      ? `Consider ${labels}, subject to a dinner-time forecast and terrace conditions. Keep an indoor alternative.`
      : `Consider ${labels} for a tentative lesson. Check the hourly forecast and golf desk before booking.`;
  } else if (days.every(day => day.status === 'avoid')) {
    title = input.activity === 'dining' ? 'Choose indoor dining for this window.' : 'Consider rescheduling or an indoor lesson.';
    summary = 'Every returned day has elevated precipitation risk or a weather hazard under the prototype’s conservative rules.';
  }
  if (freshness === 'unverified') summary += ' Source observation time was not supplied; forecast freshness is unverified.';
  return {
    title, summary, days, alerts, freshness, observedAt: typeof sourceObservedAt === 'string' ? sourceObservedAt : null,
    retrievedAt: now.toISOString(), location: weather?.location ?? input.resort.city,
    citations: citationsFor(weatherResult ?? {}), weatherReturned: Boolean(weather), forecastReturned: byDate.size > 0,
    context: results.filter(item => item?.evidence?.type === 'text' && typeof item.evidence.content === 'string')
      .slice(0, 3).map(item => ({ text: item.evidence.content.slice(0, 4000), citations: citationsFor(item) })),
    traceId: typeof payload?.traceId === 'string' ? payload.traceId : null
  };
}
