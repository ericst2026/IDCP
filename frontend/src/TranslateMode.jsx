/**
 * Translate mode (admins): Alt+click any text of any page to translate it where it is used. The editor shows the
 * text's key and file, the English, what the language has now, the other languages, and the model's suggestion;
 * what is saved is kept by the server (routes/i18n.js) and shown to everyone at once. Normal clicks keep working, so
 * dialogs, menus and tabs can be opened to reach their texts. The screens stay in English while the mode is on (the
 * language shown before comes back when it ends); the bar chooses the language the texts are translated into.
 *
 * Keyed texts carry invisible marks naming their key while the mode is on (i18n.js setMarking); texts of the English
 * dictionary are found by their English text (shared by every screen).
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from './api.js';
import { Modal } from './components.jsx';
import { currentLanguage, dictionaryTexts, fileText, i18next, isMarking, LANGUAGES, marksIn, originalText, refresh, setLanguage, setMarking, setText, unmark, useLanguages } from './i18n.js';
import { glossary, loadSaved, pluralForms } from './translations.js';

const STORE = 'idfp.translate'; // the language translated into, while the mode is on
const PREV = 'idfp.translate.prev'; // the UI language before the mode
const ATTRS = ['title', 'placeholder', 'aria-label', 'data-tip'];
const PLURAL = /_(zero|one|two|few|many|other)$/;
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** The language translate mode translates into, or null when the mode is off. */
export const translateTarget = () => {
  const v = sessionStorage.getItem(STORE);
  return v && v !== '1' ? v : v ? 'ja' : null; // '1': an earlier version's value
};
export const translateModeOn = () => translateTarget() !== null;

/** Start translate mode, translating into `lang` (else the UI's language, else Japanese); the screens show English. */
export function startTranslateMode(lang) {
  const now = currentLanguage();
  const target = lang && lang !== 'en' ? lang : now !== 'en' ? now : translateTarget() || 'ja';
  if (!translateModeOn()) sessionStorage.setItem(PREV, now);
  sessionStorage.setItem(STORE, target);
  if (now !== 'en') setLanguage('en');
  window.dispatchEvent(new Event('idfp:translate'));
}
export function stopTranslateMode() {
  const prev = sessionStorage.getItem(PREV);
  sessionStorage.removeItem(STORE);
  sessionStorage.removeItem(PREV);
  if (prev && prev !== currentLanguage()) setLanguage(prev);
  window.dispatchEvent(new Event('idfp:translate'));
}
const setTarget = (lang) => {
  sessionStorage.setItem(STORE, lang);
  window.dispatchEvent(new Event('idfp:translate'));
};

/** What kind of element a text is, for the model. */
function kind(el, attr) {
  if (attr === 'placeholder') return 'placeholder';
  if (attr) return 'tooltip';
  const tag = el.tagName?.toLowerCase();
  if (tag === 'button' || el.getAttribute?.('role') === 'button') return 'button';
  if (tag === 'a') return 'link';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'th') return 'table header';
  if (tag === 'option') return 'list choice';
  if (tag === 'label' || el.closest?.('table.kv td:first-child')) return 'field label';
  if (el.closest?.('.help')) return 'help text';
  return 'text';
}

let DICT = null;
/** The texts at an element: its own text and attributes (keyed marks first, else dictionary texts). */
function textsAt(el) {
  DICT ||= new Set(dictionaryTexts());
  const keyed = [];
  const dict = [];
  for (const n of el.childNodes || []) {
    if (n.nodeType !== Node.TEXT_NODE) continue;
    const m = marksIn(n.nodeValue);
    if (m.length) keyed.push(...m.map((x) => ({ ...x, element: kind(el) })));
    else {
      const english = norm(unmark(originalText(n) ?? n.nodeValue));
      if (english && DICT.has(english)) dict.push({ ns: '_dict', key: english, element: kind(el) });
    }
  }
  for (const a of ATTRS) {
    const v = el.getAttribute?.(a);
    if (v) keyed.push(...marksIn(v).map((x) => ({ ...x, element: kind(el, a) })));
  }
  return [...keyed, ...dict];
}

/** The texts the person Alt+clicked: at the element, else at its parents (a text split by tags), at most 12. */
function textsFrom(target) {
  let el = target;
  for (let i = 0; el && el !== document.body && i < 6; i += 1, el = el.parentElement) {
    const got = textsAt(el);
    if (got.length) return { el, items: dedupe(got) };
  }
  const all = marksIn(target.textContent).map((x) => ({ ...x, element: 'text' }));
  return all.length ? { el: target, items: dedupe(all).slice(0, 12) } : null;
}
const dedupe = (list) => [...new Map(list.map((x) => [`${x.ns}|${x.key.replace(PLURAL, '')}`, { ...x, key: x.key.replace(PLURAL, '') }])).values()];

/** Short texts around the element, for the model (without marks). */
function nearby(el) {
  const box = el.closest?.('.card, .modal, .sub-panel, table, form, nav, header') || el.parentElement;
  const out = [];
  for (const n of box?.querySelectorAll?.('h1, h2, h3, th, label, button, td:first-child, .help') || []) {
    const s = norm(unmark(n.textContent));
    if (s && s.length <= 80 && !out.includes(s)) out.push(s);
    if (out.length >= 8) break;
  }
  return out;
}

/** The keys a text needs in `lang`: a plural key has one per form the language uses. */
function formsOf(lang, item) {
  const { ns, key } = item;
  if (ns !== '_dict' && fileText('en', ns, key) === undefined && (fileText('en', ns, `${key}_other`) !== undefined || fileText('en', ns, `${key}_one`) !== undefined)) {
    return pluralForms(lang).map((f) => ({ key: `${key}_${f}`, form: f, english: fileText('en', ns, `${key}_${f}`) ?? fileText('en', ns, `${key}_other`) ?? '' }));
  }
  return [{ key, english: ns === '_dict' ? key : fileText('en', ns, key) ?? '' }];
}

/** Admins: the bar while translate mode is on, Alt+click handling and the editor. Rendered once, in App. */
export default function TranslateHost() {
  const { t } = useTranslation('common');
  const languages = useLanguages();
  const [on, setOn] = useState(translateModeOn());
  const [lang, setLang] = useState(translateTarget() || 'ja'); // the language translated into
  const [saved, setSaved] = useState(new Map());
  const [picked, setPicked] = useState(null);
  const hover = useRef(null);

  useEffect(() => {
    const changed = () => { setOn(translateModeOn()); setLang(translateTarget() || 'ja'); };
    window.addEventListener('idfp:translate', changed);
    return () => window.removeEventListener('idfp:translate', changed);
  }, []);

  // marks on while the mode is on; the saved entries of the language (their state colours the hover outline)
  useEffect(() => {
    if (on !== isMarking()) setMarking(on);
    if (!on) return undefined;
    let live = true;
    loadSaved(lang);
    api(`/i18n/entries/${lang}`).then((r) => live && setSaved(new Map(r.entries.map((e) => [`${e.ns}|${e.key}`, e])))).catch(() => {});
    return () => { live = false; };
  }, [on, lang]);

  useEffect(() => {
    if (!on) return undefined;
    const clear = () => {
      if (hover.current) hover.current.classList.remove('tr-hover', 'tr-draft', 'tr-missing');
      hover.current = null;
    };
    const ours = (e) => e.target.closest?.('.tr-ui');
    const move = (e) => {
      if (!e.altKey || ours(e)) return clear();
      const found = textsFrom(e.target);
      if (!found) return clear();
      if (hover.current !== found.el) clear();
      hover.current = found.el;
      const states = found.items.flatMap((x) => formsOf(lang, x).map((f) => saved.get(`${x.ns}|${f.key}`)?.state || (fileText(lang, x.ns, f.key) !== undefined ? 'file' : 'missing')));
      found.el.classList.add('tr-hover');
      if (states.includes('missing')) found.el.classList.add('tr-missing');
      else if (states.includes('draft')) found.el.classList.add('tr-draft');
    };
    const block = (e) => {
      if (!e.altKey || ours(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    const click = (e) => {
      if (!e.altKey || ours(e)) return;
      block(e);
      const found = textsFrom(e.target);
      clear();
      if (found) setPicked({ items: found.items, where: window.location.pathname, nearby: nearby(found.el) });
    };
    const up = (e) => { if (e.key === 'Alt') clear(); };
    document.addEventListener('mousemove', move, true);
    document.addEventListener('mousedown', block, true);
    document.addEventListener('click', click, true);
    window.addEventListener('keyup', up);
    return () => {
      clear();
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('mousedown', block, true);
      document.removeEventListener('click', click, true);
      window.removeEventListener('keyup', up);
    };
  }, [on, lang, saved]);

  if (!on) return null;
  return (
    <>
      <TranslateBar>
        <b>{t('translate.bar.title')}</b>
        <select className="no-i18n" value={lang} onChange={(e) => setTarget(e.target.value)} title={t('translate.bar.pick')}>
          {languages.filter(([code]) => code !== 'en').map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>
        <span className="small">{t('translate.bar.help')}</span>
        <button className="small" onClick={stopTranslateMode}>{t('translate.bar.exit')}</button>
      </TranslateBar>
      {picked && (
        <TranslateEditor lang={lang} picked={picked} saved={saved} onClose={() => setPicked(null)}
          onSaved={(list) => setSaved((m) => { const n = new Map(m); list.forEach((e) => (e.text ? n.set(`${e.ns}|${e.key}`, e) : n.delete(`${e.ns}|${e.key}`))); return n; })} />
      )}
    </>
  );
}

/** The editor: one text (a plural text: one field per form), its English, other languages, the model's suggestion. */
function TranslateEditor({ lang, picked, saved, onClose, onSaved }) {
  const { t } = useTranslation('common');
  const [index, setIndex] = useState(0);
  const item = picked.items[index];
  const forms = formsOf(lang, item);
  const shown = (key) => saved.get(`${item.ns}|${key}`)?.text ?? fileText(lang, item.ns, key) ?? '';
  const [texts, setTexts] = useState({});
  const [reviewed, setReviewed] = useState(true);
  // every translation server's answer: [{server, model, ms, results | error}]
  const [suggest, setSuggest] = useState({ busy: false, answers: null, error: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const langName = LANGUAGES.find(([c]) => c === lang)?.[1] || lang;

  const ask = async () => {
    setSuggest({ busy: true, answers: null, error: '' });
    try {
      const r = await api(`/i18n/suggest/${lang}`, { method: 'POST', body: { all: true,
        items: forms.map((f) => ({ ns: item.ns, key: f.key, english: f.english, where: picked.where, element: item.element, nearby: picked.nearby })),
        glossary: glossary(lang, [...saved.values()]) } });
      setSuggest({ busy: false, answers: r.answers, error: '' });
    } catch (e) {
      setSuggest({ busy: false, answers: null, error: e.message });
    }
  };
  useEffect(() => {
    setTexts(Object.fromEntries(forms.map((f) => [f.key, shown(f.key)])));
    setReviewed(true);
    setError('');
    ask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  const save = async (remove = false) => {
    setBusy(true);
    setError('');
    try {
      const done = [];
      for (const f of forms) {
        const text = remove ? '' : (texts[f.key] ?? '').trim();
        if (!remove && text === shown(f.key) && saved.get(`${item.ns}|${f.key}`)?.state === (reviewed ? 'reviewed' : 'draft')) continue;
        await api(`/i18n/entries/${lang}`, { method: 'PUT', body: { ns: item.ns, key: f.key, text, english: f.english, state: reviewed ? 'reviewed' : 'draft' } });
        setText(lang, item.ns, f.key, text);
        done.push({ ns: item.ns, key: f.key, text, english: f.english, state: reviewed ? 'reviewed' : 'draft', source: 'person' });
      }
      refresh();
      onSaved(done);
      if (index < picked.items.length - 1) setIndex(index + 1);
      else onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const others = LANGUAGES.filter(([c]) => c !== 'en' && c !== lang);
  const anySaved = forms.some((f) => saved.has(`${item.ns}|${f.key}`));
  const state = (key) => saved.get(`${item.ns}|${key}`)?.state || (fileText(lang, item.ns, key) !== undefined ? 'file' : 'missing');
  return (
    <Modal title={t('translate.editor.title', { lang: langName })} onClose={onClose} wide
      footer={<div className="row tr-ui" style={{ width: '100%' }}>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> {t('translate.editor.reviewed')}</label>
        <span className="spacer" />
        {error && <span className="small error">{error}</span>}
        {anySaved && <button disabled={busy} onClick={() => save(true)}>{t('translate.editor.remove')}</button>}
        <button onClick={onClose}>{t('actions.cancel')}</button>
        <button className="primary" disabled={busy} onClick={() => save(false)}>{t('translate.editor.save')}</button>
      </div>}>
      <div className="tr-ui">
        {picked.items.length > 1 && (
          <div className="tabs" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
            {picked.items.map((x, i) => <button key={`${x.ns}|${x.key}`} className={i === index ? 'on' : ''} onClick={() => setIndex(i)}>
              <span className="no-i18n">{norm(x.ns === '_dict' ? x.key : fileText('en', x.ns, x.key) ?? fileText('en', x.ns, `${x.key}_other`) ?? x.key).slice(0, 40)}</span></button>)}
          </div>
        )}
        <table className="kv"><tbody>
          <tr><td>{t('translate.editor.key')}</td><td className="no-i18n">
            {item.ns === '_dict'
              ? <><span className="badge warn">{t('translate.editor.shared')}</span> <span className="small muted">{t('translate.editor.sharedHelp', { file: `locales/${lang}.json` })}</span></>
              : <><code>{item.ns}.json › {item.key}</code> <span className="small muted">locales/{lang}/{item.ns}.json · {item.element}</span></>}
          </td></tr>
          {forms.map((f) => (
            <tr key={f.key}><td>{f.form ? t('translate.editor.form', { form: f.form }) : t('translate.editor.text')}</td><td>
              <div className="tr-english no-i18n">{f.english}</div>
              <div className="small muted no-i18n" style={{ margin: '4px 0' }}>
                <span className={`badge ${state(f.key) === 'reviewed' ? 'up' : state(f.key) === 'missing' ? 'down' : 'warn'}`}>{t(`translate.state.${state(f.key)}`)}</span>{' '}
                {others.map(([c, label]) => {
                  const v = item.ns === '_dict' ? fileText(c, '_dict', f.key) : i18next.getResource(c, item.ns, f.key);
                  return v ? <span key={c} style={{ marginRight: 10 }}>{label}: {v}</span> : null;
                })}
              </div>
              <textarea className="no-i18n" rows={Math.min(8, Math.max(2, Math.ceil((f.english.length || 1) / 70)))} value={texts[f.key] ?? ''} placeholder={f.english}
                onChange={(e) => setTexts((x) => ({ ...x, [f.key]: e.target.value }))} style={{ width: '100%' }} />
              {suggest.answers?.map((a, n) => {
                const s = a.results?.find((x) => x.key === f.key);
                return (
                  <div key={n} className="row small" style={{ gap: 8, marginTop: 4, alignItems: 'baseline' }}>
                    <span className="muted no-i18n" title={a.server}>{suggest.answers.length > 1 ? `${a.model}:` : t('translate.editor.model')}</span>
                    {s?.text && <span className="no-i18n">{s.text}</span>}
                    {(a.error || s?.error) && <span className="error no-i18n">{a.error || s.error}</span>}
                    {s?.text && <button className="small" onClick={() => setTexts((x) => ({ ...x, [f.key]: s.text }))}>{t('translate.editor.use')}</button>}
                  </div>
                );
              })}
            </td></tr>
          ))}
        </tbody></table>
        <div className="row small" style={{ gap: 8 }}>
          {suggest.busy && <span className="muted">{t('translate.editor.asking')}</span>}
          {suggest.error && <span className="error">{suggest.error}</span>}
          {!suggest.busy && <button className="small" onClick={ask}>{t('translate.editor.askAgain')}</button>}
        </div>
      </div>
    </Modal>
  );
}

const BAR_POS = 'idfp.translate.bar';

/**
 * The translate mode bar: drag it anywhere (by its free space or its title) when it covers something; where it was
 * put is kept for this browser tab. Double-click puts it back at the bottom left.
 */
function TranslateBar({ children }) {
  const { t } = useTranslation('common');
  const ref = useRef(null);
  const [pos, setPos] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(BAR_POS) || 'null'); } catch { return null; }
  });
  const fit = (p) => {
    const el = ref.current;
    const w = el?.offsetWidth || 300;
    const h = el?.offsetHeight || 50;
    return { x: Math.max(0, Math.min(window.innerWidth - w, p.x)), y: Math.max(0, Math.min(window.innerHeight - h, p.y)) };
  };
  useEffect(() => {
    const keep = () => setPos((p) => (p ? fit(p) : p));
    window.addEventListener('resize', keep);
    return () => window.removeEventListener('resize', keep);
  }, []);
  const down = (e) => {
    if (e.button !== 0 || e.target.closest('select, button, input, a')) return;
    e.preventDefault();
    const box = ref.current.getBoundingClientRect();
    const dx = e.clientX - box.left;
    const dy = e.clientY - box.top;
    let last = null;
    const move = (ev) => { last = fit({ x: ev.clientX - dx, y: ev.clientY - dy }); setPos(last); };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (last) sessionStorage.setItem(BAR_POS, JSON.stringify(last));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const reset = (e) => {
    if (e.target.closest('select, button, input, a')) return;
    setPos(null);
    sessionStorage.removeItem(BAR_POS);
  };
  return (
    <div ref={ref} className="tr-bar tr-ui" role="status" title={t('translate.bar.drag')} onMouseDown={down} onDoubleClick={reset}
      style={pos ? { left: pos.x, top: pos.y, bottom: 'auto' } : undefined}>
      {children}
    </div>
  );
}
