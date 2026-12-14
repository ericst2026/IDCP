/**
 * The schedules' time zone (Admin → Settings → General) is a UTC offset: "UTC", "+09:00", "-03:30", …
 * Older settings may hold a zone name; it is shown by its offset today.
 */

// the offsets in use around the world, west to east
export const UTC_OFFSETS = ['-12:00', '-11:00', '-10:00', '-09:30', '-09:00', '-08:00', '-07:00', '-06:00', '-05:00', '-04:00', '-03:30', '-03:00', '-02:00', '-01:00',
  'UTC', '+01:00', '+02:00', '+03:00', '+03:30', '+04:00', '+04:30', '+05:00', '+05:30', '+05:45', '+06:00', '+06:30', '+07:00', '+08:00', '+08:45',
  '+09:00', '+09:30', '+10:00', '+10:30', '+11:00', '+12:00', '+12:45', '+13:00', '+14:00'];

/** Minutes east of UTC → "+09:00" ("UTC" for 0). */
export function offsetValue(minutes) {
  if (!minutes) return 'UTC';
  const m = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** This computer's offset now, e.g. "+09:00". */
export const hereOffset = () => offsetValue(-new Date().getTimezoneOffset());

/** How to show a zone: "UTC", "UTC+9", "UTC+5:30", "UTC-3:30". */
export function offsetLabel(zone) {
  let v = zone || 'UTC';
  if (v !== 'UTC' && !/^[+-]\d{2}:\d{2}$/.test(v)) {
    // a zone name from older settings: its offset today
    try {
      const part = new Intl.DateTimeFormat('en', { timeZone: v, timeZoneName: 'longOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName');
      v = (part?.value || 'GMT').replace('GMT', '') || 'UTC';
    } catch {
      return v;
    }
  }
  if (v === 'UTC') return 'UTC';
  const [, sign, h, m] = v.match(/^([+-])(\d{2}):(\d{2})$/) || [];
  return sign ? `UTC${sign}${Number(h)}${m !== '00' ? `:${m}` : ''}` : 'UTC';
}
