import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { Background, Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow } from '@xyflow/react';
import CodeMirror from '@uiw/react-codemirror';
import { yaml as yamlLang } from '@codemirror/lang-yaml';
import YAML from 'yaml';
import { api, enc, fmtClock, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useScheme } from '../theme.js';
import { OwnerDialog } from './OperatorDetail.jsx';
import { CoEditors, Crumbs, dialog, DocsButton, IconButton, Modal, SearchSelect } from '../components.jsx';
import { FlowRelations } from '../UsedBy.jsx';
import { ParamTable } from '../editor/params.jsx';
import CodeModal from '../editor/CodeModal.jsx';
import Palette from '../editor/Palette.jsx';
import OperatorSearch, { favorites, markUsed, recent } from '../editor/OperatorSearch.jsx';
import Properties from '../editor/Properties.jsx';
import RunDialog from '../editor/RunDialog.jsx';
import StepNode, { edgeTypes } from '../editor/StepNode.jsx';
import { TEMPLATES, autoLayout, inputsOf, removeStep, renameStep, stepIdProblem, toGraph, uniqueId, wouldCycle, stepShape } from '../editor/model.js';
import { offsetLabel } from '../tz.js';
import { useFlowNodes } from '../editor/useFlowNodes.js';

const nodeTypes = { step: StepNode };
const EMPTY = { params: {}, steps: {}, exports: [] };

/** Drop undefined values so the spec (and its YAML) stays clean. */
const clean = (v) => JSON.parse(JSON.stringify(v ?? null));
/** The editor writes exports as {step, dataset} (the server stores the older {step, asset}; both are read). */
const toEditor = (spec) => (Array.isArray(spec?.exports)
  ? { ...spec, exports: spec.exports.map((e) => (e && typeof e === 'object' && 'asset' in e && !('dataset' in e) ? (({ asset, ...rest }) => ({ ...rest, dataset: asset }))(e) : e)) }
  : spec);

function Editor() {
  const { t } = useTranslation('editor');
  const { id } = useParams();
  const navigate = useNavigate();
  const { can, canEdit, user, nameOf } = useAuth();
  const baseSavedAt = useRef(null); // the working copy's save time this editor started from
  const scheme = useScheme();
  const rf = useReactFlow();
  const [owner, setOwner] = useState(false);
  const [flow, setFlow] = useState(null);
  const [version, setVersion] = useState(0);
  const [spec, setSpec] = useState(EMPTY);
  const [layout, setLayout] = useState({});
  const [dirty, setDirty] = useState(false);
  const [view, setView] = useState('canvas');
  const [selected, setSelected] = useState(null);
  const [problems, setProblems] = useState({ errors: [], warnings: [] });
  // the operators the editor knows (those of this flow, favorites, recent, search results): never the whole registry
  const [opsByName, setOpsByName] = useState({});
  const addOps = useCallback((list) => setOpsByName((m) => ({ ...m, ...Object.fromEntries((list || []).map((o) => [o.name, o])) })), []);
  const [quick, setQuick] = useState(null); // quick-add search: {position?} to add a step, {replace: true} to change the selected step's operator
  const [datasources, setDatasources] = useState([]);
  const [codeFor, setCodeFor] = useState(null);
  const [running, setRunning] = useState(false);
  const [relations, setRelations] = useState(false); // flows feeding / fed by this one
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState(null);
  const [yamlText, setYamlText] = useState('');
  const [yamlError, setYamlError] = useState('');
  const yamlFromUser = useRef(false);
  // engineers change and run only their own flows (admins: all)
  // a system flow (content search indexing) is run and updated by the platform: anyone may look, nobody changes it here
  const readOnly = !flow || flow.system || !canEdit(flow.owner, flow.editors);

  // ---------------------------------------------------------------- loading
  const load = useCallback(async (v) => {
    const f = await api(`/flows/${enc(id)}`);
    if (f._id !== id) { // opened by name (e.g. from a data asset): continue on the id URL
      navigate(`/flows/${f._id}`, { replace: true });
      return;
    }
    setFlow(f);
    baseSavedAt.current = f.draft?.saved_at || null;
    if (!v && f.draft?.saved_by && f.draft.saved_by !== user?.email && Date.now() - new Date(f.draft.saved_at).getTime() < 15 * 60_000) {
      setNotice({ kind: 'info', text: t('conflict.recent', { who: nameOf(f.draft.saved_by), minutes: Math.max(1, Math.round((Date.now() - new Date(f.draft.saved_at).getTime()) / 60_000)) }) });
    }
    // the editor edits the working copy (saved freely, no version). Opening a published version puts its
    // content on screen; Save makes it the working copy.
    const src = v ? await api(`/flows/${id}/versions/${v}`) : f.draft || f.latest;
    setSpec(src?.spec ? toEditor(clean(src.spec)) : EMPTY);
    setLayout(src?.layout || {});
    setVersion(v || 0);
    setDirty(false);
    setSelected(null);
  }, [id, navigate]);
  useEffect(() => {
    load().catch((e) => setNotice({ kind: 'bad', text: e.message }));
    // load the details of operators named in the flow (and favorites / recent) that the editor does not know yet
    api('/datasources').then(setDatasources).catch(() => setDatasources([]));
  }, [load]);

  // ---------------------------------------------------------------- live validation + YAML view
  useEffect(() => {
    const timer = setTimeout(() => {
      api('/flows/validate', { method: 'POST', body: { spec } }).then(setProblems).catch(() => {});
    }, 500);
    if (!yamlFromUser.current) setYamlText(YAML.stringify(spec, { lineWidth: 0 }));
    yamlFromUser.current = false;
    return () => clearTimeout(timer);
  }, [spec]);

  const change = (next, nextLayout) => {
    setSpec(next);
    if (nextLayout) setLayout(nextLayout);
    setDirty(true);
  };
  const updateStep = (sid, step, patch) => {
    let next = { ...spec, ...(patch || {}) };
    if (sid) next = { ...next, steps: { ...next.steps, [sid]: step } };
    change(clean(next));
  };

  // ---------------------------------------------------------------- canvas events
  const graph = useMemo(
    () => toGraph(spec, layout, { selected, problems: problems.errors, opsByName }),
    [spec, layout, selected, problems, opsByName],
  );
  const [nodes, applyRfChanges] = useFlowNodes(graph.nodes);
  const { edges } = graph;
  const onNodesChange = (changes) => {
    applyRfChanges(changes); // sizes, selection, drag positions inside React Flow
    let lay = null;
    changes.forEach((c) => {
      if (c.type === 'position' && c.position) {
        lay = lay || { ...autoLayout(spec.steps, layout) };
        lay[c.id] = c.position;
      }
      if (c.type === 'select' && c.selected) setSelected(c.id);
    });
    if (lay) {
      setLayout(lay);
      setDirty(true);
    }
  };
  const onNodesDelete = (deleted) => {
    if (readOnly) return;
    let next = spec;
    deleted.forEach((n) => (next = removeStep(next, n.id)));
    change(next);
    setSelected(null);
  };
  const onEdgesDelete = (deleted) => {
    if (readOnly) return;
    const steps = { ...spec.steps };
    deleted.forEach((e) => {
      const s = { ...steps[e.target] };
      if (e.data?.kind === 'context') delete s.context;
      else if (e.data?.kind === 'lookup') delete s.lookup;
      else s.inputs = inputsOf(s).filter((u) => u !== e.source);
      steps[e.target] = s;
    });
    change({ ...spec, steps });
  };
  const onConnect = ({ source, target }) => {
    if (readOnly || !source || !target) return;
    if (wouldCycle(spec.steps, source, target)) {
      setNotice({ kind: 'warn', text: t('notices.cycle', { source, target }) });
      return;
    }
    const s = spec.steps[target];
    if (inputsOf(s).includes(source)) return;
    updateStep(target, { ...s, inputs: [...inputsOf(s), source] });
  };
  const opNames = useMemo(() => Object.values(spec?.steps || {}).map((s) => String(s.operator || '').split('@')[0]).filter(Boolean), [spec]);
  useEffect(() => {
    const missing = [...new Set([...opNames, ...favorites(), ...recent()])].filter((n) => !opsByName[n]);
    if (missing.length) api('/operators', { query: { names: missing.join(',') } }).then(addOps).catch(() => {});
  }, [opNames]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Add an operator step: at a position (drop, double-click) or below the selected step, fed by the selected step. */
  const addOp = (o, position) => {
    if (readOnly || !o) return;
    addOps([o]);
    markUsed(o.name);
    const from = selected && spec.steps[selected] && o.shape !== 'source' ? selected : null;
    const sid = uniqueId(spec.steps, o.name);
    const base = autoLayout(spec.steps, layout);
    const pos = position || (from && base[from] ? { x: base[from].x, y: base[from].y + 140 } : { x: 300, y: 40 + Object.keys(spec.steps).length * 60 });
    change({ ...spec, steps: { ...spec.steps, [sid]: { operator: o.name, inputs: from ? [from] : [], params: {} } } }, { ...base, [sid]: pos });
    setSelected(sid);
  };
  /**
   * The selected step uses another operator: it keeps the parameters the new operator also has (the others are
   * dropped, after asking) and its pinned version only when the operator stays the same.
   */
  const replaceOp = async (o) => {
    if (readOnly || !o || !selected || !spec.steps[selected]) return;
    addOps([o]);
    const sid = selected;
    const old = spec.steps[sid];
    const [oldName, pin] = String(old.operator || '').split('@');
    const known = o.latest?.params || {};
    const params = Object.fromEntries(Object.entries(old.params || {}).filter(([k]) => k in known));
    const dropped = Object.keys(old.params || {}).filter((k) => !(k in known));
    const samePin = pin && oldName === o.name;
    if (dropped.length || (pin && !samePin)) {
      const lines = [
        ...(dropped.length ? [t('changeOperator.dropsParams', { operator: o.name, count: dropped.length, params: dropped.join(', ') })] : []),
        ...(pin && !samePin ? [t('changeOperator.dropsPin', { pin: `${oldName}@${pin}`, operator: o.name })] : []),
      ];
      if (!(await dialog.confirm({ title: t('changeOperator.title', { step: sid }), confirmLabel: t('changeOperator.confirm'), message: lines.join('\n\n') }))) return;
    }
    updateStep(sid, { ...old, operator: samePin ? `${o.name}@${pin}` : o.name, params });
  };
  // Ctrl+K: quick-add a step after the selected one
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !readOnly && view !== 'yaml') { e.preventDefault(); setQuick({}); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [readOnly, view]);

  const onDrop = (e) => {
    e.preventDefault();
    if (readOnly) return;
    const raw = e.dataTransfer.getData('application/idfp');
    if (!raw) return;
    const item = JSON.parse(raw);
    const position = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const sid = uniqueId(spec.steps, item.type === 'operator' ? item.name : item.kind === 'source' ? 'source' : 'step');
    const step = item.type === 'operator' ? { operator: item.name, inputs: [], params: {} } : { code: { source: TEMPLATES[item.kind] }, inputs: [], params: {} };
    change({ ...spec, steps: { ...spec.steps, [sid]: step } }, { ...autoLayout(spec.steps, layout), [sid]: position });
    setSelected(sid);
  };

  // ---------------------------------------------------------------- YAML editing
  const onYaml = (text) => {
    setYamlText(text);
    try {
      const parsed = YAML.parse(text) || {};
      if (typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('yaml.notMapping'));
      setYamlError('');
      yamlFromUser.current = true;
      change({ params: {}, exports: [], ...parsed, steps: parsed.steps || {} });
    } catch (err) {
      setYamlError(err.message.split('\n')[0]);
    }
  };

  // ---------------------------------------------------------------- save / run
  /** Save the working copy: any time, no version, run history or not. */
  const saveDraft = async (force) => {
    force = force === true;
    setNotice(null);
    try {
      const f = await api(`/flows/${id}`, { method: 'PUT', body: { draft: { spec, layout, yaml: view !== 'canvas' ? yamlText : undefined }, base_saved_at: baseSavedAt.current, force } });
      baseSavedAt.current = f.draft?.saved_at || null;
      setFlow((old) => ({ ...old, draft: f.draft }));
      setVersion(0);
      setDirty(false);
      return true;
    } catch (e) {
      if (e.details?.code === 'flow.changed' && !force && (await confirmOverwrite(e.details))) return saveDraft(true);
      setNotice({ kind: 'bad', text: e.details?.code === 'flow.changed' ? t('conflict.notSaved') : e.message });
      return false;
    }
  };
  /** Someone else saved this flow after it was opened here: ask before overwriting their changes. */
  const confirmOverwrite = (d) => dialog.confirm({
    title: t('conflict.title'), danger: true, confirmLabel: t('conflict.overwrite'),
    message: t('conflict.message', { who: nameOf(d.saved_by), when: fmtTime(d.saved_at) }),
  });
  /** Publish: what is on screen becomes the next version (schedules and sensors run published versions). */
  const save = async (force) => {
    force = force === true;
    setNotice(null);
    try {
      const v = await api(`/flows/${id}/versions`, { method: 'POST', body: { spec, layout, message, yaml: view !== 'canvas' ? yamlText : undefined, base_saved_at: baseSavedAt.current, force } });
      setSaving(false);
      setMessage('');
      setNotice({ kind: 'info', text: v.unchanged ? t('notices.unchanged', { version: v.version }) : t('notices.published', { version: v.version }) });
      await load();
    } catch (e) {
      if (e.details?.code === 'flow.changed' && !force && (await confirmOverwrite(e.details))) return save(true);
      setSaving(false);
      setNotice({ kind: 'bad', text: `${e.message}${e.details?.errors ? `: ${e.details.errors.map((x) => `${x.step ? `${x.step}: ` : ''}${x.message}`).join('; ')}` : ''}` });
    }
  };
  /** Runs the working copy (body.draft: what is on screen, saved first when changed) or a published version (body.version). */
  const run = async (body) => {
    if (body.draft && (dirty || version > 0) && !(await saveDraft())) return;
    const r = await api(`/flows/${id}/runs`, { method: 'POST', body });
    navigate(`/runs/${r._id}`);
  };
  const startRun = async () => {
    if ((dirty || version > 0) && !(await saveDraft())) return;
    setRunning(true);
  };
  const saveSettings = async (patch) => {
    const f = await api(`/flows/${id}`, { method: 'PUT', body: patch });
    setFlow((old) => ({ ...old, ...f }));
  };
  /** Delete (hide) this flow; warns first when other flows are fed by what it publishes. */
  const removeFlow = async () => {
    const rel = await api(`/flows/${id}/relations`).catch(() => null);
    const feeds = (rel?.feeds || []).map((x) => t('deleteFlow.feed', { flow: x.flow_name, asset: x.asset })).join(t('deleteFlow.feedSeparator'));
    const confirmText = feeds ? t('deleteFlow.messageWithFeeds', { name: flow.name, feeds }) : t('deleteFlow.message', { name: flow.name });
    if (!(await dialog.confirm({ title: t('deleteFlow.title'), danger: true, confirmLabel: t('deleteFlow.confirm'), message: confirmText }))) return;
    try {
      await api(`/flows/${id}`, { method: 'DELETE' });
      navigate('/flows');
    } catch (e) {
      await dialog.alert({ title: t('deleteFlow.notDeleted'), message: e.message });
    }
  };
  /** Someone else's flow: start your own from what is on screen. */
  const saveCopy = async () => {
    const name = await dialog.prompt({ title: t('saveCopy.title'), label: t('saveCopy.label'), value: t('saveCopy.defaultName', { name: flow.name }) });
    if (!name) return;
    try {
      const f = await api('/flows', { method: 'POST', body: { name, description: flow.description, spec, layout } });
      navigate(`/flows/${f._id}`);
    } catch (e) {
      setNotice({ kind: 'bad', text: e.message });
    }
  };

  if (!flow) return <div className="center muted">{notice?.text || t('loading')}</div>;
  const errCount = problems.errors.length;
  const latest = flow.latest_version;

  return (
    <>
      <div className="editor-top">
        <Crumbs items={[{ to: '/flows', label: t('common:nav.flows') }, { label: flow.name }]} />
        <SearchSelect value={version} title={t('toolbar.versionSelectTip')} style={{ width: 260 }} onChange={(v) => load(Number(v) || undefined)}
          options={[{ value: 0, label: t('toolbar.workingCopy') }, ...flow.versions.map((v) => ({ value: v.version, label: t(v.version === latest ? 'toolbar.versionOptionLatest' : 'toolbar.versionOption', { version: v.version, message: v.message || t('toolbar.noMessage') }) }))]} />
        {dirty && <span className="badge pending">{t('toolbar.unsaved')}</span>}
        {!dirty && version === 0 && (
          <span className={`badge ${flow.draft ? 'c-blue' : latest ? 'up' : ''}`} title={t('toolbar.draftTip')}>
            {flow.draft
              ? t(latest ? 'toolbar.savedNotInLatest' : 'toolbar.savedNotPublished', { time: fmtClock(flow.draft.saved_at), version: latest })
              : latest ? t('toolbar.sameAs', { version: latest }) : t('toolbar.notSaved')}
          </span>
        )}
        {version > 0 && <span className="badge paused">{t('toolbar.showingVersion', { version })}</span>}
        <span className={`badge ${errCount ? 'failed' : 'done'}`}>{errCount ? t('toolbar.problems', { count: errCount }) : t('toolbar.valid')}</span>
        <span className="spacer" />
        <div className="seg">
          {['canvas', 'split', 'yaml'].map((v) => (
            <IconButton key={v} icon={v} side="bottom" label={t(`toolbar.views.${v}`)} tip={t(`toolbar.views.${v}Tip`)} active={view === v} onClick={() => setView(v)} />
          ))}
        </div>
        <IconButton icon="layout" side="bottom" label={t('toolbar.autoLayout')} tip={t('toolbar.autoLayoutTip')} onClick={() => { setLayout(autoLayout(spec.steps, {}, true)); setDirty(true); }} />
        <DocsButton href={flow.docs_link} side="bottom" />
        <IconButton icon="related" side="bottom" label={t('toolbar.related')} tip={t('toolbar.relatedTip')} onClick={() => setRelations(true)} />
        {!readOnly && <IconButton icon="trash" danger side="bottom" label={t('toolbar.deleteFlow')} tip={t('toolbar.deleteFlowTip')} onClick={removeFlow} />}
        {!readOnly && <IconButton icon="save" side="bottom" label={t('toolbar.save')} tip={t('toolbar.saveTip')} disabled={!dirty && version === 0} onClick={() => saveDraft()} />}
        {!readOnly && <button onClick={() => setSaving(true)} disabled={!flow.draft && !dirty && version === 0} title={t('toolbar.publishTip')}>{t('toolbar.publish')}</button>}
        {readOnly && !flow?.system && can('engineer') && <button onClick={saveCopy}>{t('toolbar.saveCopy')}</button>}
        {!readOnly && (
          <button className="primary" disabled={!Object.keys(spec.steps || {}).length} title={t('toolbar.runTip')} onClick={startRun}>
            {t('toolbar.run')}
          </button>
        )}
      </div>
      {readOnly && flow && (flow.system || can('engineer')) && (
        <div className="banner warn" style={{ margin: '8px 14px 0' }}>
          {flow.system ? t('systemFlowBanner') : t('readOnlyBanner', { owner: nameOf(flow.owner) || t('nobody') })}
        </div>
      )}
      {notice && <div className={`banner ${notice.kind === 'bad' ? 'bad' : notice.kind === 'warn' ? 'warn' : ''}`} style={{ margin: '8px 14px 0' }} onClick={() => setNotice(null)}>{notice.text}</div>}
      <div className="editor-body">
        {view !== 'yaml' && <Palette opsByName={opsByName} inFlow={opNames} readOnly={readOnly} onAdd={(o) => addOp(o)} onResults={addOps} />}
        <div className="canvas-wrap">
          {view !== 'yaml' && (
            <div className="rf" onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }} onDrop={onDrop}
              onDoubleClick={(e) => { // double-click empty canvas: quick-add a step there
                if (!readOnly && e.target.classList?.contains('react-flow__pane')) setQuick({ position: rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }) });
              }}>
              <ReactFlow proOptions={{ hideAttribution: true }} colorMode={scheme} zoomOnDoubleClick={false}
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                onNodesChange={onNodesChange}
                onNodesDelete={onNodesDelete}
                onEdgesDelete={onEdgesDelete}
                onConnect={onConnect}
                onNodeClick={(_, n) => setSelected(n.id)}
                onNodeDoubleClick={(_, n) => setCodeFor(n.id)}
                onPaneClick={() => setSelected(null)}
                nodesDraggable={!readOnly}
                nodesConnectable={!readOnly}
                deleteKeyCode={readOnly ? null : ['Delete']}
                minZoom={0.2}
                onInit={(inst) => setTimeout(() => inst.fitView({ padding: 0.2, minZoom: 0.7, maxZoom: 1.1 }), 80)}
              >
                <Background gap={18} />
                <Controls />
                <MiniMap pannable zoomable nodeColor="var(--accent-soft)" nodeStrokeColor="var(--accent)" />
              </ReactFlow>
            </div>
          )}
          {view !== 'canvas' && (
            <div className="yaml-pane">
              <CodeMirror value={yamlText} theme={scheme} extensions={[yamlLang()]} onChange={onYaml} editable={!readOnly} height="100%" style={{ flex: 1, overflow: 'auto' }} />
              <div className={`yaml-status ${yamlError ? 'error' : 'muted'}`}>{yamlError || t('yaml.status')}</div>
            </div>
          )}
        </div>
        {selected && spec.steps[selected] ? (
          <Properties spec={spec} id={selected} opsByName={opsByName} onChangeOperator={() => setQuick({ replace: true })} datasources={datasources} readOnly={readOnly}
            update={updateStep}
            rename={(oldId, newId) => {
              const problem = stepIdProblem(newId, spec.steps, oldId);
              if (problem) {
                setNotice({ kind: 'warn', text: problem });
                return;
              }
              const r = renameStep(spec, autoLayout(spec.steps, layout), oldId, newId);
              change(r.spec, r.layout);
              setSelected(newId);
            }}
            remove={(sid) => { change(removeStep(spec, sid)); setSelected(null); }}
            openCode={setCodeFor} />
        ) : (
          <FlowSettings flow={flow} spec={spec} opsByName={opsByName} readOnly={readOnly} onSpec={(next) => change(next)} onSettings={saveSettings}
            onOwner={can('admin') && !flow.system ? () => setOwner(true) : null} mayManage={!flow.system && canEdit(flow.owner)}
            onEditors={(editors) => setFlow((f) => ({ ...f, editors }))} />
        )}
      </div>
      {(problems.errors.length > 0 || problems.warnings.length > 0) && (
        <div className="problems">
          {problems.errors.map((p, i) => <div key={`e${i}`} className="error" onClick={() => p.step && setSelected(p.step)}>⚠ {p.step ? <b>{p.step}: </b> : ''}{p.message}</div>)}
          {problems.warnings.map((p, i) => <div key={`w${i}`} className="muted" onClick={() => p.step && setSelected(p.step)}>{p.step ? <b>{p.step}: </b> : ''}{p.message}</div>)}
        </div>
      )}
      {owner && (
        <OwnerDialog name={flow.name} owner={flow.owner} path={`/flows/${id}/owner`} onClose={() => setOwner(false)}
          onSaved={() => { setOwner(false); load(version); }} />
      )}
      {codeFor && spec.steps[codeFor] && (
        <CodeModal id={codeFor} step={spec.steps[codeFor]} readOnly={readOnly} onClose={() => setCodeFor(null)}
          onSave={(step) => { updateStep(codeFor, step); setCodeFor(null); }} />
      )}
      {saving && (
        <Modal narrow title={t('publishDialog.title', { version: (latest || 0) + 1 })} onClose={() => setSaving(false)}
          footer={<><button onClick={() => setSaving(false)}>{t('cancel')}</button><button className="primary" onClick={() => save()}>{t('publishDialog.publish')}</button></>}>
          <p className="small muted">{t('publishDialog.text', { version: (latest || 0) + 1 })}</p>
          <label className="field">{t('publishDialog.message')}<input value={message} onChange={(e) => setMessage(e.target.value)} autoFocus placeholder={t('publishDialog.messagePlaceholder')} /></label>
        </Modal>
      )}
      {relations && <Modal medium title={t('relationsTitle', { name: flow.name })} onClose={() => setRelations(false)}><FlowRelations flowId={id} /></Modal>}
      {quick && (
        <Modal medium title={quick.replace ? t('quickAdd.replaceTitle', { step: selected }) : selected ? t('quickAdd.addAfterTitle', { step: selected }) : t('quickAdd.addTitle')} onClose={() => setQuick(null)}>
          <p className="small muted" style={{ marginTop: 0 }}>{quick.replace ? t('quickAdd.hintReplace') : selected ? t('quickAdd.hintAddAfter', { step: selected }) : t('quickAdd.hintAdd')}</p>
          <OperatorSearch autoFocus onResults={addOps}
            initialShape={!quick.replace && selected && stepShape(spec.steps[selected], opsByName) === 'split' ? 'merge' : ''}
            onPick={(o) => { if (quick.replace) replaceOp(o); else addOp(o, quick.position); setQuick(null); }} />
        </Modal>
      )}
      {running && <RunDialog spec={spec} flow={flow} opsByName={opsByName} canEdit={!readOnly} onPresets={(p) => setFlow((f) => ({ ...f, param_presets: p }))} onRun={run} onClose={() => setRunning(false)} />}
    </>
  );
}

function FlowSettings({ flow, spec, opsByName, readOnly, onSpec, onSettings, onOwner, mayManage, onEditors }) {
  const { nameOf, options } = useAuth();
  const { t } = useTranslation('editor');
  const [cron, setCron] = useState(flow.schedule?.cron || '');
  const [asset, setAsset] = useState(flow.sensor?.asset || ''); // the exported dataset the sensor watches
  const [backends, setBackends] = useState([]);
  const [exported, setExported] = useState([]); // exported datasets, offered while typing the sensor's
  useEffect(() => { api('/storage').then(setBackends).catch(() => setBackends([])); }, []);
  useEffect(() => { api('/assets').then(setExported).catch(() => setExported([])); }, []);
  const [name, setName] = useState(flow.name);
  const [description, setDescription] = useState(flow.description || '');
  const [docsLink, setDocsLink] = useState(flow.docs_link || '');
  const [saveError, setSaveError] = useState('');
  const save = async (patch) => {
    setSaveError('');
    try {
      await onSettings(patch);
    } catch (e) {
      setSaveError(e.message);
    }
  };
  // schedule and sensor: the server refuses what could never fire (a bad cron, an unknown asset); said under the field
  const [triggerError, setTriggerError] = useState({});
  const trigger = async (which, patch) => {
    setTriggerError((x) => ({ ...x, [which]: '' }));
    try {
      await onSettings(patch);
    } catch (e) {
      setTriggerError((x) => ({ ...x, [which]: e.message }));
    }
  };
  return (
    <aside className="props">
      <h3 style={{ marginTop: 0 }}>{t('settings.title')}</h3>
      <p className="small">
        <Trans t={t} i18nKey="settings.owner" values={{ owner: nameOf(flow.owner) || '—' }} components={{ b: <b /> }} />{' '}
        {onOwner && <button className="small" onClick={onOwner}>{t('settings.changeOwner')}</button>}
      </p>
      <CoEditors owner={flow.owner} editors={flow.editors || []} path={`/flows/${flow._id}/editors`} mayManage={mayManage} onSaved={onEditors} />
      <label className="field">{t('settings.name')}
        <input value={name} disabled={readOnly} onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (!name.trim()) {
              setSaveError(t('settings.nameRequired'));
              setName(flow.name);
            } else if (name.trim() !== flow.name) save({ name: name.trim() });
          }} />
      </label>
      <label className="field">{t('settings.description')}
        <textarea className="prose" rows={4} value={description} disabled={readOnly} onChange={(e) => setDescription(e.target.value)}
          onBlur={() => description !== (flow.description || '') && save({ description })} />
      </label>
      <label className="field">{t('common:docsLink.field')}
        <input value={docsLink} disabled={readOnly} placeholder="/docs/<page>#<section>" onChange={(e) => setDocsLink(e.target.value)}
          onBlur={() => docsLink.trim() !== (flow.docs_link || '') && save({ docs_link: docsLink.trim() })} />
        <span className="help" style={{ fontWeight: 'normal' }}>{t('common:docsLink.help')}</span>
      </label>
      {saveError && <p className="error small">{saveError}</p>}
      <p className="small muted">{t('settings.selectHint')}</p>
      <ParamTable spec={spec} onSpec={onSpec} readOnly={readOnly} opsByName={opsByName} />
      <label className="field">{t('settings.storage')}
        <select value={spec.execution?.storage || ''} disabled={readOnly}
          onChange={(e) => onSpec({ ...spec, execution: { ...(spec.execution || {}), storage: e.target.value || undefined } })}>
          <option value="">{options.default_work_storage ? t('settings.storageDefaultNamed', { backend: options.default_work_storage }) : t('settings.storageDefault')}</option>
          {backends.map((b) => <option key={b.name} value={b.name}>{b.name} · {b.tier}{b.label ? ` · ${b.label}` : ''}</option>)}
        </select>
        <span className="help">{t('settings.storageHelp')}</span>
      </label>
      <label className="field">{t('settings.tolerance.label')}
        <span className="row" style={{ flexWrap: 'nowrap' }}>
          <input type="number" min={0} max={50} step={0.1} disabled={readOnly} style={{ width: 90 }}
            value={spec.execution?.max_failed_ratio ? +(spec.execution.max_failed_ratio * 100).toFixed(2) : 0}
            onChange={(e) => {
              const pct = Math.min(Math.max(Number(e.target.value) || 0, 0), 50);
              onSpec({ ...spec, execution: { ...(spec.execution || {}), max_failed_ratio: pct ? pct / 100 : undefined } });
            }} />
          <span>%</span>
        </span>
        <span className="help">{t('settings.tolerance.help')}</span>
      </label>
      <h3>{t('settings.triggers')}</h3>
      <label className="check"><input type="checkbox" disabled={readOnly} checked={!!flow.schedule?.enabled} onChange={(e) => trigger('schedule', { schedule: { ...flow.schedule, cron, enabled: e.target.checked, last_at: null } })} /> {t('settings.schedule')}</label>
      <input value={cron} disabled={readOnly} placeholder="0 2 * * *" onChange={(e) => setCron(e.target.value)} onBlur={() => cron !== (flow.schedule?.cron || '') && trigger('schedule', { schedule: { ...flow.schedule, cron, last_at: null } })} style={{ width: '100%', margin: '4px 0 10px' }} />
      {triggerError.schedule && <p className="error small">{triggerError.schedule}</p>}
      <div className="small muted" style={{ marginTop: -6, marginBottom: 8 }}>{t('settings.timeZone', { zone: offsetLabel(localStorage.getItem('idfp.timezone')) })}</div>
      <label className="check"><input type="checkbox" disabled={readOnly} checked={!!flow.sensor?.enabled} onChange={(e) => trigger('sensor', { sensor: { ...flow.sensor, asset, enabled: e.target.checked } })} /> {t('settings.sensor')}</label>
      <input value={asset} disabled={readOnly} placeholder={t('settings.assetPlaceholder')} list="sensor-datasets" onChange={(e) => setAsset(e.target.value)} onBlur={() => asset !== (flow.sensor?.asset || '') && trigger('sensor', { sensor: { ...flow.sensor, asset } })} style={{ width: '100%', marginTop: 4 }} />
      <datalist id="sensor-datasets">{exported.filter((a) => a.flow !== flow.name).map((a) => <option key={a.name} value={a.name}>{a.flow}</option>)}</datalist>
      {flow.sensor?.asset && <div className="small" style={{ marginTop: 4 }}><Link to={`/datasets/asset:${flow.sensor.asset}`}>{t('settings.openDataset', { name: flow.sensor.asset })}</Link></div>}
      {triggerError.sensor && <p className="error small">{triggerError.sensor}</p>}
      <p className="small muted" style={{ marginTop: 12 }}>{t('settings.triggersHelp')}</p>
    </aside>
  );
}

export default function FlowEditor() {
  return (
    <ReactFlowProvider>
      <Editor />
    </ReactFlowProvider>
  );
}
