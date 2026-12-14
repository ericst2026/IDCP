import { getToken } from './api.js';
// The alarm sound an admin uploads (Settings → Notifications). Each browser can turn it off (Account → Preferences).
export const SOUND_OFF_KEY = 'idfp.sound.off';
export const soundOff = () => localStorage.getItem(SOUND_OFF_KEY) === '1';

let cached = { version: null, url: null };
/** The sound as a blob URL (fetched with the session token; refetched only when an admin uploads a new one). */
export async function alarmUrl(version) {
  if (cached.url && cached.version === version) return cached.url;
  const res = await fetch(`/api/v1/notifications/sound?v=${version}`, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) return null;
  if (cached.url) URL.revokeObjectURL(cached.url);
  cached = { version, url: URL.createObjectURL(await res.blob()) };
  return cached.url;
}

/** Play it once; browsers block sound until the person has clicked somewhere on the page, so failures are ignored. */
export async function playAlarm(version) {
  try {
    const url = await alarmUrl(version);
    if (url) await new Audio(url).play();
  } catch { /* blocked by the browser or no sound */ }
}
