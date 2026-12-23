/**
 * The UI's languages. Built in: English first (the code's own texts) and those with locale files in the source
 * (frontend/src/locales/<code>/, <code>.json; a column in locales/messages.json, utils/i18n.js). Admins add more in
 * Admin → Settings → Translation (settings.ui_languages: [{code, label, name}]): their texts are the ones saved in the
 * app (routes/i18n.js), English where none is; the server's messages stay English for them.
 */
import { settings } from '../services/settings.js';

export const UI_LANGUAGES = ['en', 'zh', 'fr', 'ja'];
// the built-in languages' names in English (what the translation model is told)
export const BUILT_IN_NAMES = { en: 'English', zh: 'Simplified Chinese', fr: 'French', ja: 'Japanese' };

/** The languages added in the app: [{code, label (in the language menu), name (in English)}]. */
export async function addedLanguages() {
  const list = (await settings()).ui_languages;
  return Array.isArray(list) ? list.filter((l) => l && l.code && !UI_LANGUAGES.includes(l.code)) : [];
}

/** Every UI language's code: the built-in ones, then the added ones. */
export async function allLanguages() {
  return [...UI_LANGUAGES, ...(await addedLanguages()).map((l) => l.code)];
}

/** A language's name in English (the code when unknown). */
export async function languageName(code) {
  return BUILT_IN_NAMES[code] || (await addedLanguages()).find((l) => l.code === code)?.name || code;
}
