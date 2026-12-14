import { useEffect, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import CodeMirror from '@uiw/react-codemirror';
import { python } from '@codemirror/lang-python';
import { api, enc } from '../api.js';
import { Modal } from '../components.jsx';
import { useScheme } from '../theme.js';
/** Code dialogs have a fixed size (not set by their content): wide, and tall enough for real code. */const CODE_DIALOG = { width: 'min(1400px, 96vw)', height: 'min(860px, 90vh)' };

/** Double-click on a step: edit inline code, or read a registered operator's code (and duplicate it inline). */
export default function CodeModal({ id, step, readOnly, onSave, onClose }) {
  const { t } = useTranslation('editor');
  const scheme = useScheme();
  const [code, setCode] = useState(step.code?.source || '');
  const [cls, setCls] = useState(step.code?.class || '');
  const [src, setSrc] = useState(null);
  const [promo, setPromo] = useState(null); // {name, version, description, useIt} while promoting
  const [promoteError, setPromoteError] = useState('');
  const opName = (step.operator || '').split('@')[0];

  useEffect(() => {
    if (step.code) return;
    api(`/operators/${enc(opName)}`)
      .then((op) => {
        const want = (step.operator || '').split('@')[1];
        const v = op.versions.find((x) => x.version === want) || op.versions.find((x) => x.version === op.latest_version) || op.versions[0];
        return api(`/operators/${enc(opName)}/versions/${v.version}/source`).then((s) => setSrc({ ...s, version: v.version, official: op.official }));
      })
      .catch((e) => setSrc({ text: t('codeModal.loadError', { error: e.message }) }));
  }, [opName]);

  if (!step.code) {
    return (
      <Modal wide style={CODE_DIALOG} title={t('codeModal.readOnlyTitle', { step: id, operator: `${opName}${src?.version ? `@${src.version}` : ''}` })} onClose={onClose}
        footer={!readOnly && (
          <>
            <span className="muted small" style={{ marginRight: 'auto' }}>
              {src?.official ? t('codeModal.officialNote') : t('codeModal.immutableNote')}
            </span>
            <button onClick={() => onSave({ ...step, operator: undefined, code: { source: src?.text || '' } })} disabled={!src?.text}>{t('codeModal.duplicate')}</button>
          </>
        )}>
        <CodeMirror value={src?.text || t('codeModal.loading')} theme={scheme} extensions={[python()]} editable={false} height="calc(min(860px, 90vh) - 160px)" />
      </Modal>
    );
  }

  const promote = async () => {
    setPromoteError('');
    try {
      await api('/operators/create', {
        method: 'POST',
        body: { name: promo.name.trim(), version: promo.version, description: promo.description, code, class: cls || undefined, requirements: step.code.requirements || [] },
      });
      if (promo.useIt) onSave({ ...step, code: undefined, operator: `${promo.name.trim()}@${promo.version}` });
      else onSave({ ...step, code: { ...step.code, source: code, class: cls || undefined } });
    } catch (e) {
      setPromoteError(e.message);
    }
  };
  const startPromote = async () => {
    const base = id;
    const version = await api(`/operators/${enc(base)}/next-version`).then((r) => r.version).catch(() => '0.1.0');
    setPromo({ name: base, version, description: '', useIt: true });
  };

  return (
    <Modal wide keepOpen style={CODE_DIALOG} title={t('codeModal.inlineTitle', { step: id })} onClose={onClose}
      footer={!readOnly && (
        <>
          {!promo && <button style={{ marginRight: 'auto' }} onClick={startPromote} title={t('codeModal.promoteTip')}>{t('codeModal.promote')}</button>}
          {promo && (
            <div className="row small" style={{ marginRight: 'auto' }}>
              <input value={promo.name} onChange={(e) => setPromo({ ...promo, name: e.target.value })} placeholder={t('codeModal.namePlaceholder')} style={{ width: 150 }} />
              <input value={promo.version} onChange={(e) => setPromo({ ...promo, version: e.target.value.trim() })} style={{ width: 70 }} />
              <textarea className="prose" rows={2} value={promo.description} onChange={(e) => setPromo({ ...promo, description: e.target.value })} placeholder={t('codeModal.descriptionPlaceholder')} style={{ width: 260 }} />
              <label className="check"><input type="checkbox" checked={promo.useIt} onChange={(e) => setPromo({ ...promo, useIt: e.target.checked })} /> {t('codeModal.useIt')}</label>
              <button className="primary" onClick={promote}>{t('codeModal.publish')}</button>
              <button onClick={() => setPromo(null)}>×</button>
              {promoteError && <span className="error">{promoteError}</span>}
            </div>
          )}
          <button onClick={onClose}>{t('cancel')}</button>
          <button className="primary" onClick={() => onSave({ ...step, code: { ...step.code, source: code, class: cls || undefined } })}>{t('codeModal.done')}</button>
        </>
      )}>
      <div className="code-split">
        <CodeMirror value={code} theme={scheme} extensions={[python()]} onChange={setCode} editable={!readOnly} height="calc(min(860px, 90vh) - 190px)" />
        <div className="small">
          <label className="field">{t('codeModal.class')}
            <input value={cls} onChange={(e) => setCls(e.target.value)} disabled={readOnly} />
          </label>
          <h3>{t('codeModal.contract')}</h3>
          <ul style={{ paddingLeft: 16 }}>
            {['unit', 'copies', 'setup', 'returns', 'fields', 'kinds', 'datasource'].map((k) => (
              <li key={k}><Trans t={t} i18nKey={`codeModal.rules.${k}`} components={{ b: <b />, code: <code /> }} /></li>
            ))}
          </ul>
          <p className="muted"><Trans t={t} i18nKey="codeModal.tryIt" components={{ b: <b /> }} /></p>
        </div>
      </div>
    </Modal>
  );
}
