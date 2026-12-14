import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { pickLang, useAuth } from './auth.jsx';

/** The built-in IDCP mark: a database with an orbit. */
export function Logo({ size = 56 }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#4aa3ff" /><stop offset="1" stopColor="#1557d6" /></linearGradient></defs>
      <ellipse cx="32" cy="36" rx="29" ry="9" transform="rotate(-14 32 36)" fill="none" stroke="#f5a524" strokeWidth="3" />
      <path d="M12 14v34a20 7 0 0 0 40 0V14Z" fill={`url(#${id})`} />
      <path d="M12 26a20 7 0 0 0 40 0M12 37a20 7 0 0 0 40 0" fill="none" stroke="#fff" strokeOpacity=".75" strokeWidth="1.6" />
      <ellipse cx="32" cy="14" rx="20" ry="7" fill="#7cc0ff" />
      <ellipse cx="32" cy="14" rx="6" ry="2" fill="#fff" />
      <path d="M3.9 43A29 9 -14 0 0 60.1 29" fill="none" stroke="#f5a524" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/** The platform's logo: the picture an admin chose (Admin → Settings → Branding), or the built-in mark. */
export function BrandLogo({ size = 56, src }) {
  const { options } = useAuth();
  const logo = src ?? options?.branding?.logo;
  return logo ? <img src={logo} alt="" style={{ height: size, maxWidth: size * 2.5, objectFit: 'contain', display: 'block' }} /> : <Logo size={size} />;
}

/** The names in effect: an admin's, or the built-in ones (the long name in the reader's language). */
export function useBrandNames() {
  const { t, i18n } = useTranslation('common');
  const { options } = useAuth();
  const custom = pickLang(options?.branding?.name, i18n.language);
  return { custom: Boolean(custom), name: custom || t('brand.subtitle') };
}

/** Line icons (24 × 24): the sign-in page's controls and tiles. */
const ICONS = {
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6" /></>,
  id: <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="11" r="2" /><path d="M6 16c.6-1.6 1.7-2.3 3-2.3s2.4.7 3 2.3M15 10h3M15 13.5h3" /></>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m4 7 8 6 8-6" /></>,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.1 3.9M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" /></>,
  signIn: <><path d="M14 4h5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-5M10 17l5-5-5-5M15 12H3" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m16.5 16.5 4.5 4.5" /></>,
  flow: <><rect x="3" y="3" width="6" height="6" rx="1.5" /><rect x="15" y="15" width="6" height="6" rx="1.5" /><path d="M9 6h6a3 3 0 0 1 3 3v6" /></>,
  shield: <><path d="M12 3 20 6v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3Z" /><path d="m8.5 12 2.5 2.5 4.5-5" /></>,
  // two sources feed a step that makes a new dataset (where data comes from): not the "share" glyph
  lineage: <><circle cx="4.5" cy="6" r="2.5" /><circle cx="4.5" cy="18" r="2.5" /><rect x="9.5" y="8.5" width="7" height="7" rx="1.5" /><circle cx="20" cy="12" r="2.2" /><path d="M6.6 7.5 9.5 9.8M6.6 16.5l2.9-2.3M16.5 12h1.3" /></>,
  // more icons for the sign-in page's tiles (Admin → Settings → Branding & sign-in)
  database: <><ellipse cx="12" cy="5.5" rx="7.5" ry="2.8" /><path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8" /></>,
  storage: <><rect x="3" y="4" width="18" height="7" rx="1.5" /><rect x="3" y="13" width="18" height="7" rx="1.5" /><path d="M7 7.5h.01M7 16.5h.01" /></>,
  upload: <><path d="M7 18a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.5 1.5A3.75 3.75 0 0 1 17.5 18" /><path d="M12 12v8M9 15l3-3 3 3" /></>,
  chart: <><path d="M4 20V4M4 20h16" /><path d="M8 16v-4M12 16V8M16 16v-6" /></>,
  filter: <><path d="M3 5h18l-7 8.5V19l-4 2v-7.5L3 5Z" /></>,
  layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 13 9 5 9-5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 2.9-5.5 6.5-5.5s6.5 2 6.5 5.5" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c2.1.6 3.5 2.3 3.5 5.2" /></>,
  sparkle: <><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="m8 12 2.8 2.8L16 9.5" /></>,
  code: <><path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" /></>,
  doc: <><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5Z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></>,
  cpu: <><rect x="6" y="6" width="12" height="12" rx="1.5" /><rect x="9.5" y="9.5" width="5" height="5" /><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" /></>,
  table: <><rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M3 9h18M3 14h18M9 4v16" /></>,
  server: <><rect x="3" y="3" width="18" height="8" rx="1.5" /><rect x="3" y="13" width="18" height="8" rx="1.5" /><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6" /></>,
  cloud: <><path d="M7 18a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.5 1.5A3.75 3.75 0 0 1 17.5 18Z" /></>,
  folder: <><path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6Z" /></>,
  archive: <><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" /></>,
  bolt: <><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" /></>,
  sync: <><path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4" /></>,
  terminal: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></>,
  plug: <><path d="M9 2v5M15 2v5M7 7h10v4a5 5 0 0 1-10 0V7ZM12 16v6" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="7" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" /></>,
  bot: <><rect x="4" y="8" width="16" height="11" rx="2" /><circle cx="12" cy="4" r="1" /><path d="M12 5v3M9 13h.01M15 13h.01M9 16h6M2 13v2M22 13v2" /></>,
  branch: <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="19" r="2" /><circle cx="18" cy="7" r="2" /><path d="M6 7v10M18 9c0 4-6 4-11.5 8.5" /></>,
  network: <><circle cx="12" cy="5" r="2" /><circle cx="5" cy="19" r="2" /><circle cx="19" cy="19" r="2" /><path d="M12 7v5M12 12l-5.6 5.6M12 12l5.6 5.6" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9M16 7l3 3M14 9l2 2" /></>,
  award: <><circle cx="12" cy="9" r="6" /><path d="m8.5 14-1.5 7 5-3 5 3-1.5-7" /></>,
  star: <><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3l-5.5 2.9 1-6.2L3 9.6l6.2-.9L12 3Z" /></>,
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
  trend: <><path d="m3 17 6-6 4 4 8-8M15 7h6v6" /></>,
  pie: <><path d="M12 3a9 9 0 1 0 9 9h-9V3Z" /><path d="M15 3.5A9 9 0 0 1 20.5 9H15V3.5Z" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  chat: <><path d="M4 5h16v11H9l-5 4V5Z" /><path d="M8 9h8M8 12h5" /></>,
  bell: <><path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4l2-2Z" /><path d="M10 21h4" /></>,
  book: <><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5Z" /><path d="M4 19a2 2 0 0 1 2-2h13" /></>,
  bulb: <><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2v.1h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3Z" /></>,
  rocket: <><path d="M14 4c3-1 6-1 6-1s0 3-1 6l-7 7-5-5 7-7Z" /><circle cx="15" cy="9" r="1.5" /><path d="m7 12-3 1 2 2M12 17l-1 3-2-2" /></>,
  compass: <><circle cx="12" cy="12" r="9" /><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z" /></>,
  tag: <><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9Z" /><circle cx="7.5" cy="7.5" r="1.5" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-9 9" /></>,
  video: <><rect x="3" y="6" width="13" height="12" rx="2" /><path d="m16 10 5-3v10l-5-3" /></>,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>,
};
export const LineIcon = ({ name, size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name] || ICONS.sparkle}</svg>
);
/** Icons an admin may choose for a tile. */
export const TILE_ICONS = [
  // data and storage
  'search', 'database', 'table', 'storage', 'server', 'cloud', 'upload', 'folder', 'archive', 'doc',
  // processing
  'flow', 'cpu', 'bolt', 'sync', 'filter', 'layers', 'terminal', 'code', 'plug', 'gear', 'bot', 'branch', 'network', 'lineage', 'link',
  // quality and security
  'shield', 'check', 'lock', 'key', 'eye', 'award', 'star', 'target',
  // analytics and time
  'chart', 'trend', 'pie', 'clock', 'calendar',
  // people and knowledge
  'users', 'user', 'chat', 'mail', 'bell', 'book', 'bulb', 'rocket', 'sparkle', 'compass', 'globe', 'tag',
  // media
  'image', 'video', 'mic',
];
/** The sign-in page's four tiles: [key, built-in icon, built-in colour]; texts: admin:login.features.<key> unless an admin wrote their own. */
// the four menu areas, in menu order (data catalog first: data scientists start from data)
export const FEATURES = [['catalog', 'search', '#1d6ff2'], ['pipelines', 'flow', '#11a37f'], ['quality', 'shield', '#f08a24'], ['connections', 'plug', '#7a5bd6']];
