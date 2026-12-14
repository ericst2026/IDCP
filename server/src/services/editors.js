import { User } from '../models/index.js';
import { HttpError } from '../utils/util.js';

/**
 * A co-editor list as sent by the UI: lower-case, unique, only active engineers and admins, never the owner.
 * Unknown or unsuitable people are refused with their names (so a typo is not silently dropped).
 */
export async function cleanEditors(list, owner) {
  const want = [...new Set((Array.isArray(list) ? list : []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))].filter((e) => e !== owner);
  if (want.length > 50) throw new HttpError(400, 'at most 50 co-editors');
  const ok = new Set((await User.find({ email: { $in: want }, disabled: { $ne: true }, role: { $in: ['engineer', 'admin'] } }, { email: 1 }).lean()).map((u) => u.email));
  const bad = want.filter((e) => !ok.has(e));
  if (bad.length) throw new HttpError(400, `co-editors must be active engineers or admins: ${bad.join(', ')}`);
  return want;
}

/** Co-editors to keep from an export: only people who exist here (others are dropped, like owners). */
export async function knownEditors(list, owner) {
  const want = [...new Set((Array.isArray(list) ? list : []).map((e) => String(e || '').toLowerCase()))].filter((e) => e && e !== owner);
  if (!want.length) return [];
  return (await User.find({ email: { $in: want }, disabled: { $ne: true }, role: { $in: ['engineer', 'admin'] } }, { email: 1 }).lean()).map((u) => u.email);
}
