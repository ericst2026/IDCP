// The editor's left sidebar: new inline logic (folded, on top), then operator SEARCH (the registry can hold thousands of operators,
// so it is never listed whole). With no search text: the operators of this flow, favorites and recently used.
// Drag an operator onto the canvas, or click it to add it after the selected step.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import OperatorSearch, { favorites, OpItem, recent } from './OperatorSearch.jsx';

/** Set once "New inline logic" has been opened in this browser (stops its attention pulse). */
const INLINE_SEEN = 'idfp.palette.inlineSeen';
// labels: editor palette.inline.<kind>
const INLINE = ['map', 'batch', 'split', 'merge', 'aggregate', 'source', 'sink'];

export default function Palette({ opsByName, inFlow, readOnly, onAdd, onResults }) {
  const { t } = useTranslation('editor');
  const [, bump] = useState(0);
  const drag = (e, payload) => {
    e.dataTransfer.setData('application/idfp', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
  };
  const section = (id, names) => {
    const items = [...new Set(names)].map((n) => opsByName[n]).filter(Boolean);
    if (!items.length) return null;
    return (
      <div key={id}>
        <h4>{t(`palette.${id}`)}</h4>
        {items.map((o) => (
          <OpItem key={o.name} o={o} draggable={!readOnly} onDragStart={(e) => drag(e, { type: 'operator', name: o.name })}
            onDoubleClick={() => !readOnly && onAdd(o)} onStar={() => bump((n) => n + 1)} />
        ))}
      </div>
    );
  };
  const quick = (
    <>
      {section('inFlow', inFlow)}
      {section('favorites', favorites())}
      {section('recent', recent())}
      <div className="muted small" style={{ marginTop: 8 }}>{t('palette.searchHint')}</div>
    </>
  );
  // never opened in this browser: its outline pulses a few times so editors notice it (styles.css .inline-logic.attention)
  const [seen, setSeen] = useState(() => localStorage.getItem(INLINE_SEEN) === '1');
  const inline = (
    <details className={`inline-logic${!seen && !readOnly ? ' attention' : ''}`}
      onToggle={(e) => { if (e.currentTarget.open && !seen) { localStorage.setItem(INLINE_SEEN, '1'); setSeen(true); } }}>
      <summary><h4 style={{ display: 'inline' }}>{t('palette.newInline')}</h4> <span className="muted small">{t('palette.newInlineHint')}</span></summary>
      {INLINE.map((kind) => (
        <div key={kind} className="pitem" draggable={!readOnly} onDragStart={(e) => drag(e, { type: 'inline', kind })}>
          {t(`palette.inline.${kind}`)}
          <span className="muted">{t('palette.inlineSaved')}</span>
        </div>
      ))}
    </details>
  );
  return (
    <aside className="palette">
      <div className="muted small">{t('palette.intro')}</div>
      {/* one-off Python written in this flow: the exception (operators are reusable and versioned), so folded, but on top where it is seen */}
      {inline}
      <h4>{t('palette.operators')}</h4>
      <OperatorSearch draggable readOnly={readOnly} onPick={onAdd} onResults={onResults} empty={quick} />
    </aside>
  );
}
