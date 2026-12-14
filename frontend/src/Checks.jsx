// Quality checks (data catalog): the editor (a step's Checks tab, a dataset's Quality tab) and the results.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, fmtTime } from './api.js';
import { useAuth } from './auth.jsx';
import { Badge, IconButton } from './components.jsx';
import { DataTable, optionsOf } from './DataTable.jsx';

// check → the arguments its form shows (ratio is shown in %)
export const CHECK_ARGS = {
  min_rows: ['min'],
  not_null: ['field'],
  unique: ['field'],
  in_set: ['field', 'values'],
  range: ['field', 'min', 'max'],
  max_empty: ['field', 'ratio'],
  max_drop_ratio: ['ratio'],
  text_length: ['field', 'min', 'max'],
  chat_format: ['field'],
  max_pii: ['field', 'ratio'],
};

// check → the limits a warning level may set ("warn at", next to the error limit); row: an expression rule's share
export const WARN_ARGS = { min_rows: ['min'], max_empty: ['ratio'], max_pii: ['ratio'], max_drop_ratio: ['ratio'], range: ['min', 'max'], text_length: ['min', 'max'], row: ['ratio'] };

const listOf = (text) => text.split(',').map((x) => x.trim()).filter(Boolean);
const sameList = (a, b) => a.length === b.length && a.every((x, i) => String(x) === String(b[i]));

/** Allowed values typed as "a, b, c": the text is kept as typed (a trailing comma stays), the list goes up. */
function ValuesInput({ value = [], onChange, disabled }) {
  const [text, setText] = useState(value.join(', '));
  useEffect(() => { if (!sameList(listOf(text), value)) setText(value.join(', ')); }, [JSON.stringify(value)]); // eslint-disable-line react-hooks/exhaustive-deps
  return <input disabled={disabled} value={text} placeholder="a, b, c" onChange={(e) => { setText(e.target.value); onChange(listOf(e.target.value)); }} />;
}

const numOrUndef = (v) => (v === '' || v === undefined || v === null || !Number.isFinite(Number(v)) ? undefined : Number(v));
const pctIn = (v) => (v === undefined ? '' : Math.round(v * 1000) / 10);
const pctOut = (v) => (numOrUndef(v) === undefined ? undefined : numOrUndef(v) / 100);

// the check rules (Check rules page), loaded once a minute at most and shared by every editor on the page
let rulesCache = null;
export function useCheckRules() {
  const [rules, setRules] = useState(rulesCache?.data || null);
  useEffect(() => {
    if (!rulesCache || Date.now() - rulesCache.at > 60_000) rulesCache = { at: Date.now(), p: api('/check-rules').catch(() => []) };
    let live = true;
    rulesCache.p.then((r) => { rulesCache.data = r; if (live) setRules(r); });
    return () => { live = false; };
  }, []);
  return rules || [];
}
/** After a rule changed (Check rules page): editors load the list again. */
export const forgetCheckRules = () => { rulesCache = null; };

/**
 * The server's verdict on the checks as typed, by the same rules as on save (each check, the checks against each
 * other, and against the checks they run with): [{index, level: 'error'|'warn', message}], index null for the list.
 */
function useCheckProblems(value, context, enabled) {
  const [problems, setProblems] = useState([]);
  const key = enabled ? JSON.stringify({ value, context }) : '';
  useEffect(() => {
    if (!key) {
      setProblems([]);
      return undefined;
    }
    let live = true;
    const timer = setTimeout(() => {
      api('/checks/validate', { method: 'POST', body: { checks: value, ...context } })
        .then((r) => live && setProblems(r?.problems || []))
        .catch(() => live && setProblems([]));
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return problems;
}

/** One number input of a check: a limit, or a share in %. */
function NumArg({ value, ratio, onChange, disabled, placeholder }) {
  return ratio
    ? <input disabled={disabled} type="number" min={0} max={100} step="0.1" placeholder={placeholder} value={pctIn(value)} onChange={(e) => onChange(pctOut(e.target.value))} />
    : <input disabled={disabled} type="number" placeholder={placeholder} value={value ?? ''} onChange={(e) => onChange(numOrUndef(e.target.value))} />;
}

/**
 * Edit a list of checks [{check, args, severity, warn, scope}] or [{rule, version, ...}] (a check rule). `context`
 * tells what they run with ({urn} for a dataset's checks, {spec, step} for a flow step's): problems show on the check
 * they concern, as you type; `onProblems` gets them too. `scopes`: offer "this run's rows / the whole dataset".
 * `builtinOnly` and `single`: one built-in check, no rules, no add or remove (a preset's base on the Check rules page).
 */
export function ChecksEditor({ value = [], onChange, readOnly = false, emptyText, context = {}, onProblems, scopes = false, builtinOnly = false, single = false }) {
  const { t } = useTranslation('editor');
  const rules = useCheckRules();
  const byName = Object.fromEntries(rules.map((r) => [r.name, r]));
  const problems = useCheckProblems(value, context, !readOnly && value.length > 0);
  useEffect(() => { onProblems?.(problems); }, [problems]); // eslint-disable-line react-hooks/exhaustive-deps
  const said = (i) => problems.filter((p) => p.index === i).map((p, k) => (
    <p key={k} className={`small ${p.level === 'error' ? 'error' : 'warn-text'}`} style={{ margin: 0 }}>{p.message}</p>
  ));
  const set = (i, c) => onChange(value.map((x, j) => (j === i ? c : x)));
  const setIn = (i, part, k, v) => {
    const c = value[i];
    const obj = { ...(c[part] || {}) };
    if (v === undefined || v === '') delete obj[k];
    else obj[k] = v;
    const next = { ...c, [part]: obj };
    if (!Object.keys(obj).length && part !== 'args') delete next[part];
    if (part === 'args' && c.rule !== undefined && !Object.keys(obj).length) delete next.args;
    if (part === 'warn' && next.warn) next.severity = 'error'; // two levels: the warning limit gives the warnings
    set(i, next);
  };
  const pick = (i, v) => {
    const c = value[i];
    const keep = { severity: c.severity || 'error', ...(c.scope && { scope: c.scope }) };
    if (v.startsWith('rule:')) {
      const r = byName[v.slice(5)];
      set(i, { rule: r.name, version: r.latest_version, ...keep });
    } else set(i, { check: v, args: {}, ...keep });
  };
  const groups = builtinOnly ? [] : [['official', rules.filter((r) => r.official)], ['custom', rules.filter((r) => !r.official)]];
  return (
    <div className="checks">
      {value.length === 0 && <p className="small muted">{emptyText || t('checks.none')}</p>}
      {said(null)}
      {value.map((c, i) => {
        const r = c.rule !== undefined ? byName[c.rule] : null;
        const kind = c.rule !== undefined ? r?.kind || 'unknown' : 'builtin';
        const warnKeys = kind === 'builtin' ? WARN_ARGS[c.check] || [] : kind === 'row' ? WARN_ARGS.row : [];
        const twoLevel = c.warn && Object.keys(c.warn).length > 0;
        const help = kind === 'builtin' ? t(`checks.kinds.${c.check}.help`) : r ? r.description || t(`checks.ruleKinds.${r.kind}`) : t('checks.ruleMissing', { name: c.rule });
        return (
          <div key={i} className="check-row card">
            {/* one line: number, rule, severity, scope, its arguments and warning limit; the bin stays at the right end. A narrow panel wraps the arguments under the selects. */}
            <div className="check-head">
              <div className="check-line">
                <span className="small muted" title={t('checks.number')}>{i + 1}</span>
                <select value={c.rule !== undefined ? `rule:${c.rule}` : c.check} disabled={readOnly} onChange={(e) => pick(i, e.target.value)}>
                  <optgroup label={t('checks.groups.builtin')}>
                    {Object.keys(CHECK_ARGS).map((k) => <option key={k} value={k}>{t(`checks.kinds.${k}.label`)}</option>)}
                  </optgroup>
                  {groups.filter(([, list]) => list.length).map(([g, list]) => (
                    <optgroup key={g} label={t(`checks.groups.${g}`)}>
                      {list.map((x) => <option key={x.name} value={`rule:${x.name}`} title={x.description || ''}>{x.name}</option>)}
                    </optgroup>
                  ))}
                  {c.rule !== undefined && !r && <option value={`rule:${c.rule}`}>{c.rule}</option>}
                </select>
                <select value={c.severity || 'error'} disabled={readOnly || twoLevel} onChange={(e) => set(i, { ...c, severity: e.target.value })} title={twoLevel ? t('checks.severityTwoLevel') : t('checks.severityHelp')}>
                  <option value="error">{t('checks.severity.error')}</option>
                  <option value="warn">{t('checks.severity.warn')}</option>
                </select>
                {scopes && (
                  <select value={c.scope || 'run'} disabled={readOnly} title={t('checks.scopeHelp')} onChange={(e) => { const next = { ...c, scope: e.target.value }; if (next.scope === 'run') delete next.scope; set(i, next); }}>
                    <option value="run">{t('checks.scope.run')}</option>
                    <option value="dataset">{t('checks.scope.dataset')}</option>
                  </select>
                )}
                {kind === 'builtin' && (CHECK_ARGS[c.check] || []).map((k) => (
                  <label key={k} className={`check-arg${k === 'field' || k === 'values' ? ' wide' : ''}`}>
                    <span className="small muted">{t(`checks.args.${k}`)}</span>
                    {k === 'values'
                      ? <ValuesInput disabled={readOnly} value={c.args?.values || []} onChange={(list) => setIn(i, 'args', 'values', list)} />
                      : k === 'field'
                        ? <input disabled={readOnly} value={c.args?.field || ''} placeholder={c.check === 'max_pii' ? t('checks.allTextFields') : ''} onChange={(e) => setIn(i, 'args', 'field', e.target.value.trim() || undefined)} />
                        : <NumArg disabled={readOnly} ratio={k === 'ratio'} value={c.args?.[k]} onChange={(v) => setIn(i, 'args', k, v)} />}
                  </label>
                ))}
                {kind === 'row' && (
                  <label className="check-arg" title={t('checks.rowShareHelp')}>
                    <span className="small muted">{t('checks.args.ratio')}</span>
                    <NumArg disabled={readOnly} ratio value={c.args?.ratio} placeholder="0" onChange={(v) => setIn(i, 'args', 'ratio', v)} />
                  </label>
                )}
                {warnKeys.map((k) => (
                  <label key={`w-${k}`} className="check-arg warn-arg" title={t('checks.warnHelp')}>
                    <span className="small muted">{t(warnKeys.length > 1 ? `checks.warnAt.${k}` : 'checks.warnAt.label')}</span>
                    <NumArg disabled={readOnly} ratio={k === 'ratio'} value={c.warn?.[k]} placeholder={t('checks.warnAt.optional')} onChange={(v) => setIn(i, 'warn', k, v)} />
                  </label>
                ))}
                {r && (r.kind === 'preset' || r.kind === 'dataset') && (
                  <span className="small muted check-def" title={r.kind === 'dataset' ? r.expression : ''}>{r.kind === 'preset' ? checkLabel(t, r.base || {}) : r.expression}</span>
                )}
                {c.rule !== undefined && (
                  <span className="small muted">
                    v{c.version}
                    {r && r.latest_version > c.version && !readOnly && <> <button className="small" title={t('checks.updateRuleHelp')} onClick={() => set(i, { ...c, version: r.latest_version })}>{t('checks.updateRule', { version: r.latest_version })}</button></>}
                  </span>
                )}
              </div>
              {!readOnly && !single && <IconButton icon="trash" danger label={t('checks.remove')} onClick={() => onChange(value.filter((_, j) => j !== i))} />}
            </div>
            <p className="small muted check-help">{help}</p>
            {said(i)}
          </div>
        );
      })}
      {!readOnly && !single && <button className="check-add" onClick={() => onChange([...value, { check: 'min_rows', args: { min: 1 }, severity: 'error' }])}>{t('checks.add')}</button>}
    </div>
  );
}

const STATUS_BADGE = { pass: 'up', fail: 'failed', error: 'warn', warn: 'warn' };
/** A result's state: a failure at the warning level reads "warning", not "failed". */
const statusKey = (c) => (c.status === 'fail' && c.severity === 'warn' ? 'warn' : c.status);
export function CheckStatus({ c }) {
  const { t } = useTranslation('editor');
  const k = statusKey(c);
  return <Badge s={STATUS_BADGE[k] || ''}>{t(`checks.status.${k}`, { defaultValue: k })}</Badge>;
}

const given = (v) => v !== undefined && v !== null && v !== '';
/** Limits as read: "0–100", "≥ 1", "≤ 500". */
const limits = (a) => (given(a.min) && given(a.max) ? `${a.min}–${a.max}` : given(a.min) ? `≥ ${a.min}` : given(a.max) ? `≤ ${a.max}` : '');
const pct = (r) => `${Math.round(r * 1000) / 10} %`;

/** One check as a short phrase: "not_null customer", "range amount 0–100", "min_rows · ≥ 1 · warning ≥ 1000", "my-rule v2". */
export function checkLabel(t, c) {
  const expr = c.check === 'expr_row' || c.check === 'expr_agg';
  const a = expr ? { ratio: c.args?.ratio } : c.args || {};
  const w = c.warn || {};
  const extra = [a.field, a.values && a.values.join('|'), limits(a), given(a.ratio) && pct(a.ratio),
    (given(w.min) || given(w.max) || given(w.ratio)) && t('checks.warnShort', { limit: [limits(w), given(w.ratio) && pct(w.ratio)].filter(Boolean).join(' ') })].filter(Boolean).join(' ');
  const name = c.rule ? `${c.rule} v${c.version}` : t(`checks.kinds.${c.check}.label`, { defaultValue: c.check });
  return `${name}${extra ? ` · ${extra}` : ''}`;
}

/** Results of a run's checks (run page). */
export function RunChecks({ checks }) {
  const { t } = useTranslation('editor');
  if (!checks?.length) return null;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>{t('checks.runTitle')}</h3>
      <DataTable id="run-checks" compact rows={checks} rowKey={(c) => `${c.step}|${c.on}|${c.rule || c.check}|${JSON.stringify(c.args)}|${c.scope}`}
        columns={[
          { key: 'status', label: t('checks.columns.result'), sort: statusKey, render: (c) => <CheckStatus c={c} /> },
          { key: 'step', label: t('checks.columns.step'), render: (c) => <><code>{c.step}</code>{c.on !== 'step' && <span className="small muted"> · {t('checks.onDataset', { name: c.on })}</span>}{c.scope === 'dataset' && <span className="small muted"> · {t('checks.scope.dataset')}</span>}</> },
          { key: 'check', label: t('checks.columns.check'), search: (c) => checkLabel(t, c), render: (c) => checkLabel(t, c) },
          { key: 'severity', label: t('checks.columns.severity'), render: (c) => t(`checks.severity.${c.severity}`) },
          { key: 'detail', label: t('checks.columns.detail'), className: 'small' },
        ]}
        filters={[{ key: 'status', label: t('checks.columns.result'), options: optionsOf(checks, statusKey, (v) => t(`checks.status.${v}`, { defaultValue: v })), test: (c, v) => statusKey(c) === v }]} />
    </div>
  );
}

/** A dataset's check results over time (dataset page → Quality): from runs, Check now and schedules. */
export function CheckHistory({ rows }) {
  const { t } = useTranslation('editor');
  const { nameOf } = useAuth();
  const trig = (c) => c.trigger || 'run';
  return (
    <DataTable id="dataset-check-history" compact rows={rows} rowKey={(c) => String(c._id)} empty={t('checks.noHistory')} defaultSort={{ key: 'at', dir: -1 }}
      columns={[
        { key: 'at', label: t('checks.columns.when'), className: 'small', render: (c) => fmtTime(c.at) },
        { key: 'status', label: t('checks.columns.result'), sort: statusKey, render: (c) => <CheckStatus c={c} /> },
        { key: 'check', label: t('checks.columns.check'), search: (c) => checkLabel(t, c), render: (c) => <>{checkLabel(t, c)}{c.scope === 'dataset' && <div className="small muted">{t('checks.scope.dataset')}</div>}</> },
        { key: 'trigger', label: t('checks.columns.trigger'), sort: trig, search: (c) => `${trig(c)} ${c.run_id || ''} ${c.flow || ''}`,
          render: (c) => (trig(c) === 'run'
            ? <><Link to={`/runs/${c.run_id}`}>{c.run_id}</Link> <span className="small muted">{c.flow} · {c.step}</span></>
            : <>{t(`checks.trigger.${trig(c)}`)}{c.by && <span className="small muted"> · {nameOf(c.by)}</span>}</>) },
        { key: 'detail', label: t('checks.columns.detail'), className: 'small' },
      ]}
      filters={[
        { key: 'status', label: t('checks.columns.result'), options: optionsOf(rows, statusKey, (v) => t(`checks.status.${v}`, { defaultValue: v })), test: (c, v) => statusKey(c) === v },
        { key: 'trigger', label: t('checks.columns.trigger'), options: optionsOf(rows, trig, (v) => t(`checks.trigger.${v}`)), test: (c, v) => trig(c) === v },
      ]} />
  );
}
