import NepaliDate from 'nepali-datetime';
import { CBMS } from '../cbms/cbms.constants';

const BS_DATE_RE = /^(\d{4})\.(\d{2})\.(\d{2})$/;
// Shrawan is month index 3 in nepali-datetime (0 = Baisakh); the Nepali fiscal year starts on Shrawan 1.
const FISCAL_YEAR_START_MONTH_INDEX = 3;

/**
 * AD instant -> BS date "YYYY.MM.DD" for the calendar day in Nepal, whatever the server's timezone.
 * (nepali-datetime reads the Date in local time, so 20:00 UTC — already the next morning in Nepal — would give the
 * wrong day on a UTC server. Rebuild the Nepal calendar day as local noon first.)
 */
export function toBsDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CBMS.CLIENT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
  const nepalDay = new Date(get('year'), get('month') - 1, get('day'), 12);
  return new NepaliDate(nepalDay).format(CBMS.BS_DATE_FORMAT);
}

export function isValidBsDate(value: string): boolean {
  const match = BS_DATE_RE.exec(value);
  if (!match) return false;
  const [, y, m, d] = match.map(Number);
  try {
    // Round-trips only when the day exists in that BS month (months have 29–32 days).
    return new NepaliDate(y, m - 1, d).format(CBMS.BS_DATE_FORMAT) === value;
  } catch {
    return false;
  }
}

/** BS date "2083.08.14" -> CBMS fiscal year "2083.084". */
export function fiscalYearForBsDate(bsDate: string): string {
  const match = BS_DATE_RE.exec(bsDate);
  if (!match) throw new Error(`Invalid BS date "${bsDate}"`);
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const start = monthIndex >= FISCAL_YEAR_START_MONTH_INDEX ? year : year - 1;
  return formatFiscalYear(start);
}

/**
 * Accepts "2083/84" (a common storage format in billing apps), "2083.084" (CBMS format) or "2083.2084"
 * and returns the CBMS format "2083.084". Returns null if the value is not a consecutive year pair.
 */
export function normalizeFiscalYear(value: string): string | null {
  const match = /^(\d{4})[./-](\d{2,4})$/.exec(value.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const modulus = 10 ** match[2].length; // "84" -> 100, "084" -> 1000, "2084" -> 10000
  if (end !== (start + 1) % modulus) return null;
  return formatFiscalYear(start);
}

function formatFiscalYear(startYear: number): string {
  return `${startYear}.${String((startYear + 1) % 1000).padStart(3, '0')}`;
}

/** Nepal wall-clock time "YYYY-MM-DDTHH:mm:ss" — IRD reads datetimeClient as local time, servers run in UTC. */
export function toNepalClientDateTime(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: CBMS.CLIENT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}:${get('second')}`;
}
