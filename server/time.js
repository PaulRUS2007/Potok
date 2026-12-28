const DAY_MS = 24 * 60 * 60 * 1000;

export function resolveTimeZone(input) {
  const fallback = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const candidate = String(input || '').trim() || fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: fallback });
      return fallback;
    } catch {
      return 'UTC';
    }
  }
}

/**
 * Returns a function that converts a timestamp (ms) to a YYYY-MM-DD day key
 * in the given IANA time zone.
 */
export function createDayKey(timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return function dayKey(timestampMs) {
    const parts = formatter.formatToParts(new Date(timestampMs));
    let year = '';
    let month = '';
    let day = '';
    for (const part of parts) {
      if (part.type === 'year') year = part.value;
      else if (part.type === 'month') month = part.value;
      else if (part.type === 'day') day = part.value;
    }
    return `${year}-${month}-${day}`;
  };
}

/** Adds (or subtracts) whole days from a YYYY-MM-DD key without time zone drift. */
export function addDays(day, delta) {
  const [year, month, date] = day.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, date) + delta * DAY_MS);
  return value.toISOString().slice(0, 10);
}

export function eachDay(from, to) {
  const days = [];
  let cursor = from;
  while (cursor <= to) {
    days.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return days;
}

export { DAY_MS };
