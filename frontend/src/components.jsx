import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import i18next from 'i18next';
import { useTranslation } from 'react-i18next';
import { api, dayPattern, dayToIso, getDateFormat, isoToDay } from './api.js';
import { useAuth } from './auth.jsx';

/** A coloured status word; without children, the status itself in the reader's language (common:status.*). */
export function Badge({ s, children }) {
  const { t } = useTranslation('common');
  return <span className={`badge ${s || ''}`}>{children ?? (s ? t(`status.${s}`, { defaultValue: s }) : s)}</span>;
}

/** A status word (run, item, version, health) in the reader's language. */
export const statusLabel = (v) => (v ? i18next.t(`status.${v}`, { ns: 'common', defaultValue: v }) : v);
/** How a run was started (manual, schedule, sensor), in the reader's language. */
export const triggerLabel = (v) => (v ? i18next.t(`trigger.${v}`, { ns: 'common', defaultValue: v }) : v);

/** Poll fn every `ms` while `active` is true (and once on mount / when deps change). */
export function usePoll(fn, ms, active, deps = []) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    ref.current();
    if (!active) return undefined;
    const t = setInterval(() => ref.current(), ms);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms, active, ...deps]);
}

// ---------------------------------------------------------------- icons

const ICONS = {
  rules: 'M8 1.8l5 2v4c0 3-2.2 5.3-5 6.4-2.8-1.1-5-3.4-5-6.4v-4zM5.6 8.1l1.7 1.7 3.2-3.4', // a shield with a tick (check rules)
  checks: 'M6 1.8h4v2.2H6zM4.6 2.9H3.2v11.3h9.6V2.9h-1.4M5.6 9.1l1.7 1.7 3.2-3.4', // a clipboard with a tick (Data quality → Checks)
  up: 'M13 13.5H8.5a3.5 3.5 0 0 1-3.5-3.5V2.8M2 5.8l3-3 3 3', // up one folder
  transfer: 'M2.5 5h10M10 2.5L12.5 5 10 7.5M13.5 11h-10M6 8.5L3.5 11 6 13.5', // export / import
  settings: 'M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 1 0 0-4.8zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
  usage: 'M2 13.5h12M3.5 13.5V9M6.5 13.5V5.5M9.5 13.5V7.5M12.5 13.5V3',
  audit: 'M4 1.8h5.5l3 3v9.4H4zM6 6.5h4.5M6 9h4.5M6 11.5h3',
  bell: 'M8 2a4 4 0 0 0-4 4v3l-1.3 2.3h10.6L12 9V6a4 4 0 0 0-4-4zM6.5 13a1.6 1.6 0 0 0 3 0',
  close: 'M3.5 3.5l9 9m0-9l-9 9',
  trash: 'M2.5 4.5h11M6.5 4.5V2.8h3v1.7M4 4.5l.8 9h6.4l.8-9M6.7 7v4.3M9.3 7v4.3',
  edit: 'M10.2 2.6l3.2 3.2-8.1 8.1H2.1v-3.2zM8.6 4.2l3.2 3.2',
  test: 'M1.5 8.5h3l1.8-5 3.4 10 1.8-5h3',
  explore: 'M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8zM8 6.1a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 1 0 0-3.8z',
  usedBy: 'M4 6.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 1 0 0-3.2zM12 1.9a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 1 0 0-3.2zM12 10.9a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 1 0 0-3.2zM5.4 7.2l5.2-2.7M5.4 8.8l5.2 2.7',
  runs: 'M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 1 0 8 1.8zM8 4.6V8l2.4 1.6',
  download: 'M8 2.2v8.3M4.6 7.3L8 10.7l3.4-3.4M2.8 13.6h10.4',
  upload: 'M8 10.7V2.4M4.6 5.8L8 2.4l3.4 3.4M2.8 13.6h10.4',
  newfolder: 'M1.8 4.2h4.4l1.4 1.6h6.6v7.4H1.8zM8 7.6v4M6 9.6h4',
  disable: 'M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 1 0 8 1.8zM3.6 3.6l8.8 8.8',
  enable: 'M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 1 0 8 1.8zM5.2 8.2l1.9 1.9 3.7-3.9',
  canvas: 'M2 2.5h4.5v4.5H2zM9.5 9h4.5v4.5H9.5zM4.25 7v2.5a1.5 1.5 0 0 0 1.5 1.5H9.5',
  split: 'M2 2.5h12v11H2zM8 2.5v11',
  yaml: 'M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4M9 3l-2 10',
  layout: 'M6 2h4v3H6zM1.5 11h4v3h-4zM10.5 11h4v3h-4zM8 5v3M3.5 11V8h9v3',
  save: 'M2.5 2.5h9l2 2v9h-11zM5 2.5v3.5h5V2.5M4.5 13.5V9.5h7v4',
  publish: 'M8 10V2.5M5 5.5l3-3 3 3M2.5 9.5v4h11v-4',
  run: 'M4.5 2.8v10.4L13 8z',
  menu: 'M2.5 4h11M2.5 8h11M2.5 12h11',
  collapse: 'M9 3.5L4.5 8 9 12.5M13 3.5L8.5 8l4.5 4.5',
  expand: 'M7 3.5L11.5 8 7 12.5M3 3.5L7.5 8 3 12.5',
  dashboard: 'M2.5 2.5h4.5v6h-4.5zM9 2.5h4.5v3.5H9zM9 8h4.5v5.5H9zM2.5 10.5h4.5v3H2.5z',
  operators: 'M8 1.8l5.5 3.1v6.2L8 14.2l-5.5-3.1V4.9zM2.5 4.9L8 8l5.5-3.1M8 8v6.2',
  assets: 'M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3',
  storage: 'M1.8 9.5h12.4v4H1.8zM3.5 9.5L5 3h6l1.5 6.5M11.5 11.5h.01',
  datasources: 'M2.5 4.5c0-1.2 2.5-2 5.5-2s5.5.8 5.5 2-2.5 2-5.5 2-5.5-.8-5.5-2zM2.5 4.5v7c0 1.2 2.5 2 5.5 2s5.5-.8 5.5-2v-7M2.5 8c0 1.2 2.5 2 5.5 2s5.5-.8 5.5-2',
  docs: 'M4 1.8h5.5l3 3v9.4H4zM9.5 1.8v3h3M6 8h4.5M6 10.5h4.5',
  translate: 'M1.8 3.5h7M5.3 2v1.5M3.3 3.5c.6 2.4 2.4 4.3 4.5 5M7.3 3.5c-.6 2.6-2.6 4.6-5.3 5.7M8.6 14l2.9-7 2.9 7M9.6 11.6h3.8', // two scripts (translations)
  users: 'M8 2.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5zM3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4',
  sidebar: 'M2 2.8h12v10.4H2zM6.2 2.8v10.4',
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 1 0 0-9zM10.3 10.3l3.2 3.2',
  key: 'M5 5.4a3 3 0 1 0 0 6 3 3 0 1 0 0-6zM8 8.4h6v2.4M11.5 8.4v2.4',
  lineage: 'M4 3.5a1.5 1.5 0 1 0 0 .1M4 12.5a1.5 1.5 0 1 0 0 .1M12 8a1.5 1.5 0 1 0 0 .1M5.5 3.6c3 0 2.5 4.4 5 4.4M5.5 12.4c3 0 2.5-4.4 5-4.4',
  datasets: 'M2.5 3.5h8M2.5 6.5h8M2.5 9.5h4M11 8.6a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 1 0 0-4.2zM12.5 12.3l1.7 1.7',
  tables: 'M2 2.5h12v11H2zM2 6h12M2 9.75h12M6.5 6v7.5', // a grid (what a scan found)
  calendar: 'M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3',
  related: 'M3.5 2.5v5.2a2.3 2.3 0 0 0 2.3 2.3h4.7M3.5 2.5a1.4 1.4 0 1 0 0 .1M12.5 10a1.5 1.5 0 1 0 0 .1M3.5 7.7v5.8M3.5 13.5a1.4 1.4 0 1 0 0 .1',
};

export function Icon({ name, size = 18 }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name] || ''} />
    </svg>
  );
}

/**
 * A day typed in the person's date format (Preferences), with a calendar button. `value` and `onChange` use
 * "yyyy-mm-dd" ('' when empty); a day that is not real is marked and not passed on.
 */
export function DateInput({ value = '', onChange, placeholder, width = 130 }) {
  const { t } = useTranslation('common');
  const f = getDateFormat();
  const [text, setText] = useState(isoToDay(value, f));
  const [bad, setBad] = useState(false);
  const sent = useRef(value);
  const picker = useRef(null);
  useEffect(() => { if (value !== sent.current) { sent.current = value; setText(isoToDay(value, f)); setBad(false); } }, [value, f]);
  const send = (iso) => { sent.current = iso; onChange(iso); };
  const typed = (v) => {
    setText(v);
    const iso = v.trim() ? dayToIso(v, f) : '';
    setBad(iso === null);
    if (iso !== null && iso !== sent.current) send(iso);
  };
  return (
    <span className="date-input">
      <input value={text} placeholder={placeholder || dayPattern(f)} title={dayPattern(f)} aria-invalid={bad || undefined} className={bad ? 'bad' : ''} style={{ width }}
        onChange={(e) => typed(e.target.value)} onBlur={() => !bad && setText(isoToDay(sent.current, f))} />
      <button type="button" className="date-pick" aria-label={t('pickDay')} title={t('pickDay')}
        onClick={() => { try { picker.current.showPicker(); } catch { picker.current.focus(); } }}><Icon name="calendar" size={15} /></button>
      <input ref={picker} type="date" tabIndex={-1} aria-hidden="true" className="date-native" value={sent.current || ''}
        onChange={(e) => { setText(isoToDay(e.target.value, f)); setBad(false); send(e.target.value); }} />
    </span>
  );
}

/** A button showing only an icon; `label` names it for screen readers, `tip` (default: label) is the tooltip
 *  describing what it does. `side`: where the tooltip opens (left by default, so it fits in the last table column). */
export function IconButton({ icon, label, tip, onClick, danger = false, disabled = false, side = 'left', active = false, primary = false }) {
  return (
    <button type="button" className={`icon-btn${danger ? ' icon-danger' : ''}${active ? ' on' : ''}${primary ? ' icon-primary' : ''}`} aria-pressed={active || undefined} onClick={onClick} disabled={disabled}
      aria-label={label} data-tip={tip || label} data-side={side}>
      <Icon name={icon} />
    </button>
  );
}

/** The Docs button of an operator or flow (its docs_link): a docs page opens in the app, a web page in a new tab.
 *  Nothing without a link. */
export function DocsButton({ href, side = 'left' }) {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  if (!href) return null;
  const open = (e) => {
    e.stopPropagation();
    if (href.startsWith('/') && !href.startsWith('//')) navigate(href);
    else window.open(href, '_blank', 'noopener,noreferrer');
  };
  return <IconButton icon="docs" side={side} label={t('docsLink.label')} tip={t('docsLink.tip')} onClick={open} />;
}

/** The close (×) icon of dialogs and panels. */
export function CloseButton({ onClick, title }) {
  const { t } = useTranslation('common');
  return <IconButton icon="close" label={title ?? t('actions.close')} onClick={onClick} />;
}

/** Where a detail page sits, above its title: "Datasets / name". items: [{ to?, label }]; the last one is this page. */
export function Crumbs({ items }) {
  return (
    <nav className="crumbs small" aria-label="breadcrumb">
      {items.map((c, i) => (
        <span key={i}>
          {i > 0 && <span className="crumb-sep" aria-hidden="true">/</span>}
          {c.to && i < items.length - 1 ? <Link to={c.to}>{c.label}</Link> : <span className="crumb-here" aria-current="page">{c.label}</span>}
        </span>
      ))}
    </nav>
  );
}

/**
 * A dropdown list (SearchSelect, MultiPick) drawn over the page, fixed under its box, or above it when there is
 * more room there: a dialog's or panel's scrolling body never clips it (no second scrollbar inside the dialog).
 */
function FloatingMenu({ anchor, className, menuRef, children }) {
  const placeOf = () => {
    const r = anchor.current?.getBoundingClientRect();
    if (!r) return null;
    const below = window.innerHeight - r.bottom - 10;
    const above = r.top - 10;
    const up = below < 220 && above > below;
    return { left: Math.max(4, r.left), minWidth: r.width, maxWidth: Math.max(r.width, Math.min(560, window.innerWidth - r.left - 8)),
      maxHeight: Math.max(120, Math.min(320, up ? above : below)), ...(up ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }) };
  };
  const [place, setPlace] = useState(placeOf);
  const update = useRef(null);
  update.current = () => {
    const next = placeOf();
    if (next) setPlace((p) => (JSON.stringify(p) === JSON.stringify(next) ? p : next));
  };
  useLayoutEffect(() => update.current()); // each render: the box may have moved (a chip added above it, ...)
  useEffect(() => {
    const on = () => update.current();
    window.addEventListener('resize', on);
    window.addEventListener('scroll', on, true); // the page or a dialog body scrolled: follow the box
    return () => { window.removeEventListener('resize', on); window.removeEventListener('scroll', on, true); };
  }, []);
  if (!place) return null;
  // mousedown inside (scrollbar, a note) keeps the focus in the box, so the list stays open
  return createPortal(
    <div className={`pick-menu floating ${className}`} ref={menuRef} style={place} onMouseDown={(e) => e.preventDefault()}>{children}</div>,
    document.body,
  );
}

const openModals = []; // ids of the open dialogs, topmost last: Escape closes only the topmost
let modalSeq = 0;

/**
 * A dialog. Escape or a click beside it closes it, unless keepOpen (forms with edits to lose): then only × or the
 * footer's buttons do. Lists inside it (SearchSelect, MultiPick) take Escape first and close only themselves.
 */
export function Modal({ title, onClose, children, footer, narrow, medium, wide, style, keepOpen = false }) {
  const [id] = useState(() => `modal-${++modalSeq}`);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    openModals.push(id);
    const key = (e) => { if (e.key === 'Escape' && !keepOpen && openModals[openModals.length - 1] === id) { e.preventDefault(); close.current?.(); } };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); openModals.splice(openModals.indexOf(id), 1); };
  }, [id, keepOpen]);
  return (
    <div className="modal-bg" onMouseDown={(e) => !keepOpen && e.target === e.currentTarget && onClose()}>
      <div className={`modal ${narrow ? 'narrow' : medium ? 'medium' : wide ? 'wide' : ''}`} style={style} role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}>
        <div className="mh">
          <strong id={`${id}-t`}>{title}</strong>
          <span className="spacer" />
          <CloseButton onClick={onClose} />
        </div>
        <div className="mb">{children}</div>
        {footer && <div className="mf">{footer}</div>}
      </div>
    </div>
  );
}

export function useAsync(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const reload = () =>
    fn()
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((error) => setState((s) => ({ ...s, error, loading: false })));
  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { ...state, reload };
}

const ORDER = ['done', 'reused', 'skipped', 'running', 'pending', 'failed', 'upstream_failed'];
const COLORS = { done: 'var(--good)', reused: 'var(--reused)', skipped: 'var(--skip)', running: 'var(--accent)', pending: 'var(--warn)', failed: 'var(--bad)', upstream_failed: '#f09a9a' };

export function CountsBar({ counts }) {
  const { t } = useTranslation('common');
  const total = Object.values(counts || {}).reduce((a, b) => a + b, 0);
  if (!total) return null;
  return (
    <div className="bar" title={ORDER.filter((k) => counts[k]).map((k) => t('counts.title', { status: t(`status.${k}`), n: counts[k] })).join('  ')}>
      {ORDER.filter((k) => counts[k]).map((k) => (
        <span key={k} style={{ width: `${(100 * counts[k]) / total}%`, background: COLORS[k] }} />
      ))}
    </div>
  );
}

export const countsText = (c) =>
  ORDER.filter((k) => c?.[k])
    .map((k) => i18next.t('counts.item', { ns: 'common', n: c[k], status: i18next.t(`status.${k}`, { ns: 'common' }) }))
    .join(' · ');

// ---------------------------------------------------------------- in-app dialogs (instead of the browser's)

let showDialog = null; // set by <DialogHost/>, mounted once in App

/** Promise-based dialogs styled like the rest of the UI:
 *    if (!(await dialog.confirm({ title, message, confirmLabel: 'Delete', danger: true }))) return;
 *    await dialog.alert({ title: 'Could not delete', message: e.message });
 *    const name = await dialog.prompt({ title, message, label, value });   // null when cancelled */
export const dialog = {
  confirm: (o) => new Promise((resolve) => showDialog?.({ kind: 'confirm', ...o, resolve })),
  alert: (o) => new Promise((resolve) => showDialog?.({ kind: 'alert', ...(typeof o === 'string' ? { message: o } : o), resolve })),
  prompt: (o) => new Promise((resolve) => showDialog?.({ kind: 'prompt', ...o, resolve })),
  close: () => closeDialog?.(), // e.g. a link inside a dialog's message was followed: cancel it
};
let closeDialog = null;

export function DialogHost() {
  const { t } = useTranslation('common');
  const [d, setD] = useState(null);
  const [value, setValue] = useState('');
  useEffect(() => {
    showDialog = (next) => { setValue(next.value ?? ''); setD(next); };
    return () => { showDialog = null; };
  }, []);
  if (!d) return null;
  const close = (result) => { setD(null); d.resolve(result); };
  const cancelValue = d.kind === 'prompt' ? null : d.kind === 'alert' ? undefined : false;
  closeDialog = () => close(cancelValue);
  const ok = () => close(d.kind === 'prompt' ? value : d.kind === 'alert' ? undefined : true);
  return (
    <Modal narrow title={d.title || (d.kind === 'alert' ? t('dialog.notice') : t('dialog.pleaseConfirm'))} onClose={() => close(cancelValue)}
      footer={(
        <>
          {d.kind !== 'alert' && <button autoFocus={d.danger && d.kind !== 'prompt'} onClick={() => close(cancelValue)}>{t('actions.cancel')}</button>}
          <button className={d.danger ? 'primary danger' : 'primary'} autoFocus={d.kind !== 'prompt' && !d.danger} onClick={ok}>
            {d.confirmLabel || (d.kind === 'alert' ? t('actions.ok') : d.kind === 'prompt' ? t('actions.ok') : t('actions.confirm'))}
          </button>
        </>
      )}>
      {d.message && <p className="prewrap" style={{ marginTop: 0 }}>{d.message}</p>}
      {d.kind === 'prompt' && (
        <label className={`field${d.label ? '' : ' stacked'}`}>{d.label || ''}
          <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ok()} />
        </label>
      )}
    </Modal>
  );
}

/**
 * Pick several values from a long list: the chosen ones as chips (× removes), a search box that suggests matches
 * (every word must appear), Enter or click adds. For lists too long to show whole (data sources, ...).
 */
export function MultiPick({ value = [], options = [], onChange, placeholder, disabled = false, labelOf = (v) => v }) {
  const { t } = useTranslation('common');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = options.filter((o) => !value.includes(o) && words.every((w) => `${o} ${labelOf(o)}`.toLowerCase().includes(w))).slice(0, 8);
  const add = (o) => { if (o) onChange([...value, o]); setQ(''); };
  const box = useRef(null);
  return (
    <div className="multi-pick">
      {value.length > 0 && (
        <div className="chips">
          {value.map((v) => (
            <span key={v} className={`chip${options.includes(v) ? '' : ' missing'}`} title={options.includes(v) ? v : t('multiPick.notRegistered', { value: v })}>
              <span className="mono">{labelOf(v)}</span>
              {!disabled && <button type="button" aria-label={t('multiPick.remove', { value: v })} onClick={() => onChange(value.filter((x) => x !== v))}>×</button>}
            </span>
          ))}
        </div>
      )}
      {!disabled && (
        <div className="pick-box" ref={box}>
          <input value={q} placeholder={placeholder ?? t('multiPick.placeholder')} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
            onChange={(e) => { setQ(e.target.value); setOpen(true); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(matches[0]); } if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }} />
          {open && (q || matches.length > 0) && (
            <FloatingMenu anchor={box} className="mp-menu">
              {matches.map((o) => <button type="button" key={o} className="mono" onMouseDown={(e) => { e.preventDefault(); add(o); }}>{labelOf(o)}</button>)}
              {!matches.length && <div className="small muted">{t('noMatch')}</div>}
              {options.length - value.length > matches.length && matches.length === 8 && <div className="small muted">{t('multiPick.typeMore')}</div>}
            </FloatingMenu>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Pick one value from a list that can grow long (data sources, datasets, people, versions...): looks like a select,
 * but typing filters (every word must appear). Arrow keys move, Enter picks, Escape closes.
 * options: [{ value, label, hint?, count? }]. emptyLabel: offers "" (none / all) at the top. display(option|null):
 * the closed text (defaults to the option's label).
 */
export function SearchSelect({ value, options = [], onChange, emptyLabel, placeholder, disabled = false, display, title, style, className = '', limit = 60, autoFocus = false }) {
  const { t } = useTranslation('common');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const menu = useRef(null);
  const box = useRef(null);
  const cur = options.find((o) => String(o.value) === String(value ?? '')) || null;
  const closed = display ? display(cur) : cur ? cur.label : (value ? String(value) : (emptyLabel ?? ''));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = options.filter((o) => words.every((w) => `${o.value} ${o.label} ${o.hint || ''}`.toLowerCase().includes(w)));
  const shown = [...(emptyLabel !== undefined && !words.length ? [{ value: '', label: emptyLabel, none: true }] : []), ...found.slice(0, limit)];
  const pick = (o) => { setOpen(false); setQ(''); if (o && String(o.value) !== String(value ?? '')) onChange(o.value); };
  useEffect(() => { setHi(Math.max(0, shown.findIndex((o) => String(o.value) === String(value ?? '')))); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { menu.current?.children[hi]?.scrollIntoView?.({ block: 'nearest' }); }, [hi, open]);
  const key = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return setOpen(true);
      setHi((h) => Math.min(shown.length - 1, Math.max(0, h + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') { e.preventDefault(); if (open) pick(shown[hi]); else setOpen(true); }
    else if (e.key === 'Escape' && (open || q)) { e.stopPropagation(); setOpen(false); setQ(''); }
  };
  return (
    <div className={`search-select${open ? ' open' : ''} ${className}`} style={style} title={title} ref={box}>
      <input value={open ? q : closed} placeholder={open ? (closed || placeholder || t('searchSelect.placeholder')) : (placeholder || '')} disabled={disabled} autoFocus={autoFocus}
        readOnly={!open} onClick={() => !disabled && setOpen(true)} onFocus={() => !disabled && setOpen(true)}
        onBlur={() => setTimeout(() => { setOpen(false); setQ(''); }, 150)}
        onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={key} />
      {open && (
        <FloatingMenu anchor={box} menuRef={menu} className="ss-menu">
          {shown.map((o, i) => (
            <button type="button" key={`${o.none ? '∅' : ''}${o.value}`} className={`${i === hi ? 'hi' : ''}${String(o.value) === String(value ?? '') ? ' on' : ''}${o.none ? ' none' : ''}`}
              onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(o); }}>
              <span>{o.label}</span>
              {o.hint && <span className="small muted"> {o.hint}</span>}
              {o.count != null && <span className="small muted count">{o.count}</span>}
            </button>
          ))}
          {!found.length && <div className="small muted">{t('noMatch')}</div>}
          {found.length > limit && <div className="small muted">{t('searchSelect.more', { shown: limit, total: found.length })}</div>}
        </FloatingMenu>
      )}
    </div>
  );
}

/**
 * Co-editors of a flow or operator: people who may edit, publish and run it besides its owner. The owner and admins
 * add or remove them (saved at once); everyone else sees the list.
 */
export function CoEditors({ owner, editors = [], path, mayManage, onSaved }) {
  const { t } = useTranslation('common');
  const { nameOf } = useAuth();
  const [people, setPeople] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (mayManage) api('/people').then(setPeople).catch(() => setPeople([]));
  }, [mayManage]);
  const save = async (list) => {
    setError('');
    try {
      const r = await api(path, { method: 'PUT', body: { editors: list } });
      onSaved(r.editors);
    } catch (e) {
      setError(e.message);
    }
  };
  const options = [...new Set([...(people || []).map((p) => p.email).filter((e) => e !== owner), ...editors])];
  return (
    <div className="field">
      <span>{t('coEditors.label')}</span>
      {mayManage
        ? <MultiPick value={editors} options={options} onChange={save} placeholder={t('coEditors.placeholder')} labelOf={nameOf} />
        : <span className="small">{editors.length ? editors.map(nameOf).join(', ') : t('coEditors.none')}</span>}
      <span className="help">{t('coEditors.help')}</span>
      {error && <span className="error">{error}</span>}
    </div>
  );
}

/** "owner +2" for lists: the owner, and how many co-editors (named in the tooltip). */
export function OwnerCell({ owner, editors = [] }) {
  const { nameOf } = useAuth();
  return (
    <span className="small" title={editors.length ? `${nameOf(owner) || '—'} + ${editors.map(nameOf).join(', ')}` : nameOf(owner) || ''}>
      {nameOf(owner) || '—'}{editors.length > 0 && <span className="muted"> +{editors.length}</span>}
    </span>
  );
}
