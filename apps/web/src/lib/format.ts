// Indian number/date formatting. Money is bigint paise; never floats.
const inNumber = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const inInt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

export function formatInr(paise: bigint): string {
  if (typeof paise !== 'bigint') throw new TypeError('formatInr expects bigint paise');
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const whole = inInt.format(abs / 100n);
  const frac = abs % 100n;
  const fracStr = frac === 0n ? '' : `.${frac.toString().padStart(2, '0')}`;
  return `${neg ? '-' : ''}₹${whole}${fracStr}`;
}

export function formatNumber(n: number): string {
  return inNumber.format(n);
}

type DateInput = string | Date;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(d: DateInput, timeZone: string) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(typeof d === 'string' ? new Date(d) : d)) o[p.type] = p.value;
  return o;
}

export function formatDate(d: DateInput, timeZone: string): string {
  const p = parts(d, timeZone);
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]} ${p.year}`;
}

export function formatTime24(d: DateInput, timeZone: string): string {
  const p = parts(d, timeZone);
  return `${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

export function formatDateTime(d: DateInput, timeZone: string): string {
  return `${formatDate(d, timeZone)}, ${formatTime24(d, timeZone)}`;
}
