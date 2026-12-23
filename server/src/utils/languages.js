/**
 * The UI's languages. English is always there (the code's own texts). Every other language is one of the list in
 * Admin → Settings → Translation (settings.ui_languages: [{code, label, name, by, at}]): taking one out removes it
 * from the language menus, adding one puts it there at once.
 *
 * Some languages have files in the source (SOURCE_LANGUAGES: frontend/src/locales/<code>/, <code>.json; a column in
 * locales/messages.json, utils/i18n.js); their texts are those files, with what is saved in the app over them. A
 * language without files has only the texts saved in the app (translate mode, the model), English where none is.
 * Taking out a language with files keeps its files: adding it again shows them again.
 */
import { settings, updateSettings } from '../services/settings.js';

/** The languages with files in the source: their menu name and their name in English (what the model is told). */
export const SOURCE_LANGUAGES = {
  zh: { label: '中文', name: 'Simplified Chinese' },
  fr: { label: 'Français', name: 'French' },
  ja: { label: '日本語', name: 'Japanese' },
};
/** English and the languages with files in the source (the branding texts have a field for each). */
export const UI_LANGUAGES = ['en', ...Object.keys(SOURCE_LANGUAGES)];

let migrated = false;

/**
 * The languages besides English, as the list in the settings has them, each with `source` (it has files in the
 * source). The first time (a list from before the languages with files were in it): those are added in front.
 */
export async function uiLanguages() {
  const s = await settings();
  let list = Array.isArray(s.ui_languages) ? s.ui_languages.filter((l) => l && l.code && l.code !== 'en') : [];
  if (!migrated && !s.ui_languages_listed) {
    const missing = Object.entries(SOURCE_LANGUAGES).filter(([code]) => !list.some((l) => l.code === code))
      .map(([code, v]) => ({ code, ...v, by: 'seed', at: new Date() }));
    list = [...missing, ...list];
    await updateSettings({ ui_languages: list, ui_languages_listed: true }, 'seed');
  }
  migrated = true;
  return list.map((l) => ({ ...l, source: Boolean(SOURCE_LANGUAGES[l.code]) }));
}

/** Every UI language's code: English, then the list's. */
export async function allLanguages() {
  return ['en', ...(await uiLanguages()).map((l) => l.code)];
}

/** A language's name in English (the code when unknown). */
export async function languageName(code) {
  if (code === 'en') return 'English';
  return (await uiLanguages()).find((l) => l.code === code)?.name || SOURCE_LANGUAGES[code]?.name || code;
}
