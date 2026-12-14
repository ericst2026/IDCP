import { useEffect } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, Handle, Position, useUpdateNodeInternals } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { CountsBar, countsText } from '../components.jsx';
import { LineIcon } from '../Brand.jsx';

// the icon of each shape (the box's colour comes from its shape too: styles.css .stepnode.shape-*)
const SHAPE_ICONS = { source: 'database', map: 'bolt', split: 'branch', merge: 'layers', aggregate: 'pie', sink: 'upload' };

/**
 * An edge whose label (a condition, a join, "lookup") sits near one end instead of halfway: the labels of edges
 * leaving the same step then stand under their own targets and never cover each other. A long label is cut short;
 * the whole text shows on hover. data.labelAt: where along the edge (0 = source, 1 = target).
 */
export function LabelEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, style, markerEnd, label, labelStyle, data }) {
  const [path, midX, midY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  let x = midX;
  let y = midY;
  if (targetY > sourceY) { // the usual top-down edge: a point on its curve (control points half the height away)
    const t = data?.labelAt ?? 0.7;
    const d = (targetY - sourceY) / 2;
    const b = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3];
    x = (b[0] + b[1]) * sourceX + (b[2] + b[3]) * targetX;
    y = b[0] * sourceY + b[1] * (sourceY + d) + b[2] * (targetY - d) + b[3] * targetY;
  }
  return (
    <>
      <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
      {label && (
        <EdgeLabelRenderer>
          <div className="edge-label nodrag nopan" title={label}
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`, color: labelStyle?.fill, fontSize: labelStyle?.fontSize }}>
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const edgeTypes = { label: LabelEdge };

/** One step box on the canvas: name, step logic, shape, execution summary, condition, problems, run counts.
 *  Note: never give elements inside a node the CSS classes "source" or "target" — React Flow uses them to find
 *  handles (a badge with class "source" once became the edge's start point). */
export default function StepNode({ data, selected }) {
  const { t } = useTranslation('editor');
  const { id, step, shape, problems, counts } = data;
  const label = step?.code ? t('node.inlinePython') : step?.operator || t('node.noLogic');
  const errs = problems.filter((p) => p.level !== 'warning');
  const exec = [
    step.strategy || 'ray_tasks',
    step.replicas > 1 ? `×${step.replicas}` : '',
    step.batch_size ? t('node.batch', { size: step.batch_size }) : '',
    step.resources?.num_gpus ? `GPU ${step.resources.num_gpus}` : '',
  ].filter(Boolean).join(' · ');

  // A source step has no input handle; when the shape becomes known (operators load), re-measure the handles.
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, shape, updateNodeInternals]);

  return (
    <div className={`stepnode shape-${shape} ${selected ? 'selected' : ''} ${errs.length ? 'err' : ''}`} title={errs.map((p) => p.message).join('\n')}>
      {shape !== 'source' && <Handle type="target" position={Position.Top} />}
      <div className="h">
        <span className="node-icon"><LineIcon name={SHAPE_ICONS[shape] || 'cpu'} size={19} /></span>
        <span className="node-title">
          <span className="name">{id}</span>
          {shape && <span className="node-shape">{shape}</span>}
        </span>
        {errs.length > 0 && <span className="badge failed">{errs.length} ⚠</span>}
      </div>
      <div className="op">{label}</div>
      {shape !== 'source' && <div className="meta">{exec}</div>}
      {step.when && <div className="cond">when {step.when}</div>}
      {step.group_of && <div className="meta">{t('node.mergesChildren', { step: step.group_of })}</div>}
      {shape === 'aggregate' && <div className="meta">{step.group_by ? t('node.oneResultPer', { group: step.group_by }) : t('node.oneResult')}</div>}
      {counts && (
        <>
          <CountsBar counts={counts} />
          <div className="counts">{countsText(counts)}</div>
        </>
      )}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}
