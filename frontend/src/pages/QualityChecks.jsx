// Data quality → Checks: every quality check in use, one row each, with its latest result. Dataset checks (a
// dataset's Quality tab), step checks (the latest published version of each flow) and freshness rules.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, enc, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Badge, dialog, IconButton, useAsync, usePoll } from '../components.jsx';
import { DataTable, optionsOf } from '../DataTable.jsx';
import { checkLabel } from '../Checks.jsx';
import { datasetLink, KIND_BADGE } from './Datasets.jsx';

/** A row's result: pass | warn | fail | error (not checked) | late | none (not run yet). */
export const resultOf = (x) => {
  const r = x.result;
  if (!r || r.status === 'none') return 'none';
  if (r.status === 'late') return 'late';
  if (r.status === 'fail') return (r.severity || x.check.severity) === 'warn' ? 'warn' : 'fail';
  return r.status;
};
const BADGE = { pass: 'up', warn: 'warn', fail: 'failed', error: 'warn', late: 'warn', none: '' };
// worst first when sorting by result
const RANK = { fail: 0, late: 1, warn: 2, error: 3, none: 4, pass: 5 };

export default function QualityChecks() {
  const { t } = useTranslation('data');
  const { t: te } = useTranslation('editor');
  const { nameOf } = useAuth();
  const list = useAsync(() => api('/checks'), []);
  const [starting, setStarting] = useState('');
  const rows = list.data || [];
  const running = rows.some((x) => x.running);
  usePoll(() => { if (running) list.reload(); }, 4000, running, []); // while a Check now runs

  const checkNow = async (x) => {
    setStarting(x.urn);
    try {
      await api(`/datasets/${enc(x.urn)}/check-now`, { method: 'POST' });
      list.reload();
    } catch (e) {
      await dialog.alert({ title: t('quality.checkNow'), message: e.message });
    } finally {
      setStarting('');
    }
  };
  const target = (x) => (x.target === 'dataset' ? x.dataset : `${x.flow} ${x.step}`);
  const rule = (x) => (x.type === 'freshness' ? t('quality.freshnessRule', { count: x.check.args.hours }) : checkLabel(te, x.check));
  const state = (x) => resultOf(x);
  const counts = Object.fromEntries(['fail', 'warn', 'late', 'error', 'none'].map((k) => [k, rows.filter((x) => state(x) === k).length]));
  const trigger = (x) => {
    const r = x.result;
    if (!r) return '';
    if (x.type === 'freshness') return r.run_id ? <><span className="small muted">{t('quality.lastWritten')}</span> <Link to={`/runs/${r.run_id}`} style={{ whiteSpace: 'nowrap' }}>{r.run_id}</Link></> : '';
    if (r.trigger === 'run') {
      return <><Link to={`/runs/${r.run_id}`} style={{ whiteSpace: 'nowrap' }}>{r.run_id}</Link>{r.run_trigger && r.run_trigger !== 'manual' && <span className="small muted"> · {t(`quality.runTrigger.${r.run_trigger}`, { defaultValue: r.run_trigger })}</span>}</>;
    }
    return <>{te(`checks.trigger.${r.trigger}`, { defaultValue: r.trigger })}{r.by && <span className="small muted"> · {nameOf(r.by)}</span>}</>;
  };
  const detail = (x) => {
    const r = x.result;
    if (!r) return <span className="muted">{x.target === 'step' ? t('quality.notRunStep') : t('quality.notRunDataset')}</span>;
    if (x.type === 'freshness') {
      return r.status === 'late' ? t('quality.lateSince', { time: fmtTime(r.since) })
        : r.status === 'none' ? t('quality.neverWritten')
          : <>{t('quality.onTime')}{r.due_at && <span className="muted"> · {t('quality.nextDue', { time: fmtTime(r.due_at) })}</span>}</>;
    }
    return r.detail;
  };

  return (
    <div>
      <h1>{t('quality.title')}</h1>
      <p className="muted">{t('quality.intro')}</p>
      {list.error && <p className="error">{list.error.message}</p>}
      {list.data && (
        <p className="small">
          {t('quality.summary', { count: rows.length })}
          {['fail', 'warn', 'late', 'error', 'none'].filter((k) => counts[k]).map((k) => <span key={k}> · <Badge s={BADGE[k]}>{t(`quality.state.${k}`)}</Badge> {counts[k]}</span>)}
        </p>
      )}
      <DataTable id="quality-checks" remember rows={list.data} rowKey={(x) => x.id} searchPlaceholder={t('quality.search')} empty={t('quality.empty')}
        defaultSort={{ key: 'result', dir: 1 }}
        columns={[
          { key: 'target', label: t('quality.columns.target'), sort: target, search: (x) => `${target(x)} ${x.urn || ''}`,
            render: (x) => (x.target === 'dataset'
              ? <><Link to={datasetLink(x.urn)}>{x.dataset}</Link> <Badge s={KIND_BADGE[x.dataset_kind]}>{t(`datasets.kinds.${x.dataset_kind}`, { defaultValue: x.dataset_kind })}</Badge></>
              : <><Link to={`/flows/${enc(x.flow_id)}`}>{x.flow}</Link> <span className="muted small">v{x.flow_version}</span> · <code>{x.step}</code></>) },
          { key: 'rule', label: t('quality.columns.rule'), sort: rule, search: rule, render: (x) => rule(x) },
          { key: 'severity', label: t('quality.columns.severity'), sort: (x) => x.check.severity,
            render: (x) => <>{te(`checks.severity.${x.check.severity}`, { defaultValue: x.check.severity })}{x.check.warn && <div className="small muted">{t('quality.twoLevel')}</div>}</> },
          { key: 'scope', label: t('quality.columns.scope'), sort: (x) => x.check.scope, className: 'small',
            render: (x) => (x.type === 'freshness' ? t('quality.scope.freshness') : t(`quality.scope.${x.check.scope === 'dataset' ? 'dataset' : x.target === 'step' ? 'step' : 'run'}`)) },
          { key: 'result', label: t('quality.columns.result'), sort: (x) => RANK[state(x)] ?? 9,
            render: (x) => <>
              <Badge s={BADGE[state(x)]}>{t(`quality.state.${state(x)}`)}</Badge>
              {x.running && x.type === 'check' && <> <Badge s="running">{t('quality.running')}</Badge></>}
            </> },
          { key: 'detail', label: t('quality.columns.detail'), sortable: false, className: 'small', search: (x) => x.result?.detail || '', render: detail },
          { key: 'at', label: t('quality.columns.when'), className: 'small', sort: (x) => x.result?.at || '', render: (x) => (x.result?.at ? fmtTime(x.result.at) : '') },
          { key: 'trigger', label: t('quality.columns.trigger'), sortable: false, className: 'small', render: trigger },
          { key: 'actions', label: '', sortable: false, className: 'actions',
            render: (x) => <span className="row" style={{ gap: 4, justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
              {x.target === 'dataset' && x.may_check && x.type === 'check' && (
                <IconButton icon="run" label={t('quality.checkNow')} tip={x.running ? t('quality.running') : t('quality.checkNowTip')} disabled={x.running || starting === x.urn} onClick={() => checkNow(x)} />
              )}
              {x.target === 'dataset'
                ? <Link className="small" to={`${datasetLink(x.urn)}?tab=quality`}>{t('quality.open')}</Link>
                : <Link className="small" to={`/flows/${enc(x.flow_id)}`}>{t('quality.openFlow')}</Link>}
            </span> },
        ]}
        filters={[
          { key: 'result', label: t('quality.columns.result'), options: optionsOf(rows, state, (v) => t(`quality.state.${v}`)), test: (x, v) => state(x) === v },
          { key: 'severity', label: t('quality.columns.severity'), options: optionsOf(rows, (x) => x.check.severity, (v) => te(`checks.severity.${v}`, { defaultValue: v })), test: (x, v) => x.check.severity === v },
          { key: 'target', label: t('quality.filters.target'), options: optionsOf(rows, (x) => (x.type === 'freshness' ? 'freshness' : x.target), (v) => t(`quality.targets.${v}`)),
            test: (x, v) => (x.type === 'freshness' ? 'freshness' : x.target) === v },
        ]} />
      <p className="small muted" style={{ marginTop: 12 }}>{t('quality.help')}</p>
    </div>
  );
}
