// The data catalog's lineage graph: datasets → flows → datasets (plans/data-catalog.md, feature 1).
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Background, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider } from '@xyflow/react';
import { api, enc, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Badge, CloseButton, IconButton, SearchSelect, useAsync } from '../components.jsx';
import { useScheme } from '../theme.js';
import { datasetLink } from './Datasets.jsx';

export const lineageLink = (node) => `/lineage?node=${encodeURIComponent(node)}`;

/** "Lineage" button for a dataset (urn) or a flow (flow:<id or name>). */
export function LineageButton({ node, side = 'bottom' }) {
  const { t } = useTranslation('data');
  const navigate = useNavigate();
  return <IconButton icon="lineage" side={side} label={t('lineage.button')} tip={t('lineage.buttonTip')} onClick={(e) => { e.stopPropagation(); navigate(lineageLink(node)); }} />;
}

function LineageNode({ data }) {
  return (
    <div className={`lineage-node ${data.type}${data.center ? ' is-start' : ''}${data.picked ? ' is-picked' : ''}`} title={data.title}>
      <Handle type="target" position={Position.Left} />
      <div className="small muted">{data.caption}</div>
      <div className="lineage-label">{data.label}</div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
const nodeTypes = { lineage: LineageNode };

// which configured check a stored result belongs to (as the server's checkSig: rule by name and version, else kind and arguments)
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
const sig = (c) => (c?.rule ? `R|${c.rule}|${Number(c.version)}` : `C|${c?.check}|${canon(c?.args || {})}`);
const STATE_BADGE = { fail: 'failed', warn: 'warn', error: 'warn', none: '', pass: 'up' };

/** A dataset's checks by their latest result: "3 checks · failed 1 · passed 2", and when they last ran. */
function QualityFact({ urn, checks }) {
  const { t } = useTranslation('data');
  const h = useAsync(() => api(`/datasets/${enc(urn)}/checks`), [urn]);
  const total = t('lineage.node.checks', { count: checks.length });
  if (h.loading || h.error) return total;
  const latest = new Map(); // results come newest first
  for (const r of h.data || []) if (r.on !== 'step' && !latest.has(sig(r))) latest.set(sig(r), r);
  const counts = {};
  let at = null;
  for (const c of checks) {
    const r = latest.get(sig(c));
    const s = !r ? 'none' : r.status === 'fail' ? ((r.severity || c.severity) === 'warn' ? 'warn' : 'fail') : r.status;
    counts[s] = (counts[s] || 0) + 1;
    if (r && (!at || r.at > at)) at = r.at;
  }
  return <>{total}{Object.keys(STATE_BADGE).filter((k) => counts[k]).map((k) => <span key={k}> · <Badge s={STATE_BADGE[k]}>{t(`quality.state.${k}`)}</Badge> {counts[k]}</span>)}
    {at && <div className="muted">{t('lineage.node.checkedAt', { time: fmtTime(at) })}</div>}</>;
}

/** Facts the box does not show, for the clicked box: a dataset's owners, last write, readers/writers, checks;
 *  a flow's owner, published version, schedule and last run. One request per click. */
function NodeFacts({ n }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const isFlow = n.type === 'flow';
  const d = useAsync(() => api(isFlow ? `/flows/${enc(n.flow_id)}` : `/datasets/${enc(n.id)}`), [n.id]);
  if (d.loading) return <p className="small muted">{t('lineage.node.loading')}</p>;
  if (d.error) return <p className="error small">{d.error.message}</p>;
  const x = d.data;
  const rows = [];
  if (isFlow) {
    rows.push([t('lineage.node.owner'), nameOf(x.owner)]);
    rows.push([t('lineage.node.version'), x.latest_version ? `v${x.latest_version}` : <span className="muted">{t('lineage.node.notPublished')}</span>]);
    if (x.schedule?.cron) rows.push([t('lineage.node.schedule'), <code>{x.schedule.cron}</code>]);
    rows.push([t('lineage.node.lastRun'), x.last_run ? <><Link to={`/runs/${x.last_run.id}`}>{x.last_run.id}</Link> <Badge s={x.last_run.status} /><div className="muted">{fmtTime(x.last_run.at)}</div></> : <span className="muted">{t('lineage.node.never')}</span>]);
  } else {
    const now = (x.uses || []).filter((u) => u.current !== false);
    const flowsWith = (role) => new Set(now.filter((u) => u.role === role).map((u) => u.flow_id)).size;
    rows.push([t('lineage.node.owners'), (x.owners || []).length ? x.owners.map(nameOf).join(', ') : <span className="muted">—</span>]);
    rows.push([t('lineage.node.lastWritten'), x.last_written ? fmtTime(x.last_written) : <span className="muted">{t('lineage.node.never')}</span>]);
    rows.push([t('lineage.node.flows'), t('lineage.node.flowsValue', { w: flowsWith('write'), r: flowsWith('read') })]);
    rows.push([t('lineage.node.quality'), <>{(x.checks || []).length ? <QualityFact urn={n.id} checks={x.checks} /> : <span className="muted">{t('lineage.node.noChecks')}</span>}{x.late_since && <> <Badge s="warn">{t('datasets.freshness.late')}</Badge></>}</>]);
  }
  return <table className="kv small"><tbody>{rows.map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody></table>;
}

/** Columns by distance from the chosen node: upstream left, downstream right. */
function layout(g, t, center) {
  const cols = new Map();
  for (const n of g.nodes) (cols.get(n.depth) || cols.set(n.depth, []).get(n.depth)).push(n);
  const nodes = [];
  for (const [depth, list] of cols) {
    list.sort((a, b) => String(a.label).localeCompare(String(b.label)));
    list.forEach((n, i) => nodes.push({
      id: n.id, type: 'lineage', position: { x: depth * 270, y: (i - (list.length - 1) / 2) * 90 },
      data: { ...n, center: n.id === center, caption: n.type === 'flow' ? t('lineage.flow') : t(`datasets.kinds.${n.kind}`, { defaultValue: n.kind }), title: n.id },
    }));
  }
  const edges = g.edges.map((e) => ({
    id: e.id, source: e.from, target: e.to, label: e.step_id, data: e, animated: false,
    markerEnd: { type: MarkerType.ArrowClosed }, style: e.current ? undefined : { strokeDasharray: '5 4', opacity: 0.6 },
  }));
  return { nodes, edges };
}

export default function Lineage() {
  const scheme = useScheme(); // the graph in the person's theme
  const { t } = useTranslation('data');
  const [params, setParams] = useSearchParams();
  const node = params.get('node') || '';
  const up = Number(params.get('up') || 2);
  const down = Number(params.get('down') || 2);
  const all = params.get('all') === '1';
  const navigate = useNavigate();
  const set = (k, v) => { const p = new URLSearchParams(params); if (v === '' || v === null) p.delete(k); else p.set(k, v); setParams(p); };
  const g = useAsync(() => (node ? api('/lineage', { query: { node, up, down, all: all ? 1 : undefined } }) : Promise.resolve(null)), [node, up, down, all]);
  const datasets = useAsync(() => api('/datasets'));
  const flows = useAsync(() => api('/flows'));
  const [edge, setEdge] = useState(null);
  const [picked, setPicked] = useState(null); // the box clicked once: its details beside the graph
  const base = useMemo(() => (g.data ? layout(g.data, t, g.data.node) : null), [g.data, t]);
  const graph = useMemo(() => (base && picked ? { ...base, nodes: base.nodes.map((n) => (n.id === picked.id ? { ...n, data: { ...n.data, picked: true } } : n)) } : base), [base, picked]);
  const choices = [
    ...(datasets.data || []).map((d) => [d.urn, d.name]),
    ...(flows.data || []).map((f) => [`flow:${f._id}`, `${t('lineage.flow')}: ${f.name}`]),
  ];
  const open = (n) => navigate(n.type === 'flow' ? `/flows/${enc(n.flow_id)}` : datasetLink(n.id));
  return (
    <div>
      <h1>{t('lineage.title')}</h1>
      <p className="muted">{t('lineage.intro')}</p>
      <div className="row" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
        <label>{t('lineage.start')}{' '}
          <SearchSelect value={node} emptyLabel="—" style={{ width: 380 }} options={choices.map(([v, l]) => ({ value: v, label: l }))} onChange={(v) => { setEdge(null); setPicked(null); set('node', v); }} />
        </label>
        <label>{t('lineage.up')}{' '}<select value={up} onChange={(e) => set('up', e.target.value)}>{[0, 1, 2, 3, 5].map((n) => <option key={n}>{n}</option>)}</select></label>
        <label>{t('lineage.down')}{' '}<select value={down} onChange={(e) => set('down', e.target.value)}>{[0, 1, 2, 3, 5].map((n) => <option key={n}>{n}</option>)}</select></label>
        <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={all} onChange={(e) => set('all', e.target.checked ? '1' : '')} /> {t('lineage.all')}</label>
      </div>
      {g.error && <p className="error">{g.error.message}</p>}
      {!node && <p className="muted">{t('lineage.pick')}</p>}
      {graph && (
        <div className="grid2" style={{ gridTemplateColumns: edge || picked ? '1fr 320px' : '1fr' }}>
          <div className="card" style={{ height: 560, padding: 0 }}>
            {graph.nodes.length <= 1 && <p className="muted" style={{ padding: 12 }}>{t('lineage.alone')}</p>}
            <ReactFlowProvider>
              <ReactFlow key={g.data.node + up + down + all} proOptions={{ hideAttribution: true }} colorMode={scheme} nodes={graph.nodes} edges={graph.edges} nodeTypes={nodeTypes}
                nodesDraggable nodesConnectable={false} minZoom={0.2} fitView fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
                onNodeClick={(_, n) => { setEdge(null); setPicked(n.data); }}
                onNodeDoubleClick={(_, n) => { setEdge(null); setPicked(null); if (n.id !== node) set('node', n.id); }}
                onEdgeClick={(_, e) => { setPicked(null); setEdge(e.data); }}
                onPaneClick={() => setPicked(null)}>
                <Background gap={18} />
                <Controls showInteractive={false} />
              </ReactFlow>
            </ReactFlowProvider>
          </div>
          {picked && !edge && (
            <div className="card">
              <div className="row"><strong>{picked.caption}</strong><span className="spacer" /><CloseButton onClick={() => setPicked(null)} /></div>
              <p className="lineage-label" style={{ margin: '8px 0 2px', fontWeight: 600 }}>{picked.label}</p>
              <NodeFacts n={picked} />
              <div className="lineage-actions">
                {picked.id !== node && <button onClick={() => { const id = picked.id; setPicked(null); set('node', id); }}>{t('lineage.node.center')}</button>}
                <button className="primary" onClick={() => open(picked)}>{picked.type === 'flow' ? t('lineage.node.openFlow') : t('lineage.node.openDataset')}</button>
              </div>
            </div>
          )}
          {edge && (
            <div className="card">
              <div className="row"><strong>{t('lineage.edge.title')}</strong><span className="spacer" /><CloseButton onClick={() => setEdge(null)} /></div>
              <table className="kv small"><tbody>
                <tr><td>{t('lineage.flow')}</td><td><Link to={`/flows/${enc(edge.flow_id)}`}>{edge.flow_name}</Link></td></tr>
                <tr><td>{t('datasets.page.columns.step')}</td><td><code>{edge.step_id}</code> · {t(`datasets.page.roles.${edge.role}`)}</td></tr>
                <tr><td>{t('datasets.page.columns.version')}</td><td>v{edge.flow_version}{!edge.current && <span className="muted"> · {t('lineage.edge.old')}</span>}</td></tr>
                <tr><td>{t('datasets.page.columns.lastRun')}</td><td><Link to={`/runs/${edge.last_run_id}`}>{edge.last_run_id}</Link><div className="muted">{fmtTime(edge.last_at)}</div></td></tr>
                <tr><td>{t('datasets.page.columns.runs')}</td><td>{edge.runs}</td></tr>
              </tbody></table>
              <p className="small muted">{t('lineage.edge.items')}</p>
            </div>
          )}
        </div>
      )}
      {graph && <p className="small muted">{t('lineage.help')}</p>}
    </div>
  );
}
