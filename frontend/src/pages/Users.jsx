import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { dialog, IconButton, Modal, useAsync } from '../components.jsx';
import { DataTable } from '../DataTable.jsx';

// the roles (stored values); their names and what they may do: admin:users.roles.<role>.label / .what
const ROLES = ['viewer', 'engineer', 'admin'];

export default function Users() {
  const { t } = useTranslation('admin');
  const users = useAsync(() => api('/users'));
  const { user: me } = useAuth();
  const [edit, setEdit] = useState(null); // {} = new user
  const [error, setError] = useState('');

  const pending = (users.data || []).filter((u) => u.pending);
  const [roleFor, setRoleFor] = useState({}); // email -> role chosen for a pending request
  const act = async (path, body, done) => {
    setError('');
    try {
      const r = await api(path, { method: 'POST', body });
      users.reload();
      if (done) await done(r);
    } catch (e) {
      setError(e.message);
    }
  };
  const resetPassword = async (u) => {
    if (!(await dialog.confirm({ title: t('users.resetPassword.title'), confirmLabel: t('users.resetPassword.confirm'),
      message: t('users.resetPassword.message', { user: u.username || u.email }) }))) return;
    await act(`/users/${encodeURIComponent(u.email)}/reset-password`, {}, (r) => dialog.alert({ title: t('users.resetPassword.doneTitle'),
      message: t('users.resetPassword.doneMessage', { user: u.username || u.email, password: r.temporary }) }));
  };

  const patch = async (u, body) => {
    setError('');
    try {
      await api(`/users/${encodeURIComponent(u.email)}`, { method: 'PATCH', body });
      users.reload();
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <div>
      <div className="row">
        <h1>{t('users.title')}</h1>
        <span className="spacer" />
        <button className="primary" onClick={() => setEdit({})}>{t('users.add')}</button>
      </div>
      <p className="muted">
        {ROLES.map((k, i) => (
          <span key={k}>{i ? ' · ' : ''}<Trans t={t} i18nKey="users.roleItem" values={{ label: t(`users.roles.${k}.label`), what: t(`users.roles.${k}.what`) }} components={{ b: <b /> }} /></span>
        ))}
        {t('users.rolesEnd')}{t('users.intro')}
      </p>
      {error && <p className="error">{error}</p>}
      {pending.length > 0 && (
        <div className="card" style={{ marginBottom: 14, borderColor: 'var(--warn)' }}>
          <h3 style={{ marginTop: 0 }}>{t('users.pending.title', { n: pending.length })}</h3>
          <table><tbody>{pending.map((u) => (
            <tr key={u.email}>
              <td><b>{u.name}</b> <span className="mono">{u.username}</span> <span className="muted">{u.email}</span></td>
              <td className="small muted">{t('users.pending.asked', { time: fmtTime(u.created_at) })}</td>
              <td>
                <select value={roleFor[u.email] || 'viewer'} onChange={(e) => setRoleFor((m) => ({ ...m, [u.email]: e.target.value }))} title={t('users.pending.roleToGive')}>
                  {ROLES.map((k) => <option key={k} value={k}>{t(`users.roles.${k}.label`)}</option>)}
                </select>
              </td>
              <td className="actions"><div className="row">
                <button className="primary small" onClick={() => act(`/users/${encodeURIComponent(u.email)}/approve`, { role: roleFor[u.email] || 'viewer' })}>{t('users.pending.approve')}</button>
                <button className="small danger" onClick={async () => (await dialog.confirm({ title: t('users.pending.rejectTitle'), danger: true, confirmLabel: t('users.pending.reject'), message: t('users.pending.rejectMessage', { user: u.username || u.email }) }))
                  && act(`/users/${encodeURIComponent(u.email)}/reject`)}>{t('users.pending.reject')}</button>
              </div></td>
            </tr>
          ))}</tbody></table>
        </div>
      )}
      <DataTable id="users" remember rows={(users.data || []).filter((u) => !u.pending)} rowKey={(u) => u.email} searchPlaceholder={t('users.table.search')} defaultSort={{ key: 'username', dir: 1 }}
        empty={t('users.table.empty')} rowClass={(u) => (u.disabled ? 'dim' : '')}
        columns={[
          { key: 'username', label: t('users.fields.userId'), search: (u) => `${u.username || ''} ${u.email}`,
            render: (u) => <><span className="mono">{u.username}</span>{u.email === me.email && <span className="muted small"> {t('users.table.you')}</span>}<div className="small muted">{u.email}</div></> },
          { key: 'name', label: t('users.fields.name') },
          { key: 'role', label: t('users.fields.role'), render: (u) => (
            <select value={u.role} disabled={u.email === me.email} title={u.email === me.email ? t('users.table.ownRole') : ''}
              onChange={(e) => patch(u, { role: e.target.value })}>
              {ROLES.map((k) => <option key={k} value={k}>{t(`users.roles.${k}.label`)}</option>)}
            </select>
          ) },
          { key: 'flows', label: t('users.fields.flows'), className: 'num' },
          { key: 'operators', label: t('users.fields.operators'), className: 'num' },
          { key: 'disabled', label: t('common:columns.status'), render: (u) => (u.disabled ? <span className="badge disabled">{t('users.status.disabled')}</span> : <span className="badge active">{t('users.status.active')}</span>) },
          { key: 'created_at', label: t('common:columns.created'), className: 'small muted', render: (u) => fmtTime(u.created_at) },
          { key: 'updated_at', label: t('common:columns.updated'), className: 'small muted', sort: (u) => u.updated_at || u.created_at || '', render: (u) => fmtTime(u.updated_at || u.created_at) },
          { key: 'actions', label: '', sortable: false, className: 'actions', render: (u) => (
            <div className="icon-row">
              <IconButton icon="edit" label={t('users.actions.edit')} tip={t('users.actions.editTip')} onClick={() => setEdit(u)} />
              <IconButton icon="key" label={t('users.actions.resetPassword')} tip={t('users.actions.resetPasswordTip')} onClick={() => resetPassword(u)} />
              {u.email !== me.email && (u.disabled
                ? <IconButton icon="enable" label={t('users.actions.enable')} tip={t('users.actions.enableTip')} onClick={() => patch(u, { disabled: false })} />
                : <IconButton icon="disable" danger label={t('users.actions.disable')} tip={t('users.actions.disableTip')} onClick={() => patch(u, { disabled: true })} />)}
            </div>
          ) },
        ]}
        filters={[
          { key: 'role', label: t('users.fields.role'), options: ROLES.map((k) => ({ value: k, label: t(`users.roles.${k}.label`) })), test: (u, v) => u.role === v },
          { key: 'status', label: t('users.fields.status'), options: [{ value: 'active', label: t('users.filter.active') }, { value: 'disabled', label: t('users.filter.disabled') }],
            test: (u, v) => (v === 'disabled') === !!u.disabled },
        ]} />
      {edit && <UserDialog user={edit} me={me} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); users.reload(); }} />}
    </div>
  );
}

function UserDialog({ user, me, onClose, onSaved }) {
  const { t } = useTranslation(['admin', 'common']);
  const { options } = useAuth();
  const isNew = !user.email;
  const [form, setForm] = useState({ email: user.email || '', username: user.username || '', name: user.name || '', role: user.role || 'engineer', password: '', again: '' });
  const [error, setError] = useState('');
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const save = async () => {
    setError('');
    if ((isNew || form.password) && form.password !== form.again) { setError(t('users.form.passwordsDiffer')); return; }
    try {
      const { again, ...fields } = form; // eslint-disable-line no-unused-vars
      if (isNew) await api('/users', { method: 'POST', body: { ...fields, username: fields.username || undefined } });
      else {
        const body = { name: form.name, ...(form.username && form.username !== user.username ? { username: form.username } : {}), ...(form.role !== user.role ? { role: form.role } : {}), ...(form.password ? { password: form.password } : {}) };
        await api(`/users/${encodeURIComponent(user.email)}`, { method: 'PATCH', body });
      }
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <Modal title={isNew ? t('users.add') : t('users.form.editTitle', { user: user.username || user.email })} narrow keepOpen onClose={onClose}
      footer={<><button onClick={onClose}>{t('common:actions.cancel')}</button><button className="primary" onClick={save}>{isNew ? t('users.add') : t('common:actions.save')}</button></>}>
      <label className="field">{t('users.fields.userId')}<input value={form.username} onChange={set('username')} autoFocus={isNew} placeholder={isNew ? t('users.form.userIdPlaceholder') : ''} />
        <span className="help">{t('users.form.userIdHelp')}</span>
      </label>
      {isNew && <label className="field">{t('users.fields.email')}<input value={form.email} onChange={set('email')} /></label>}
      <label className="field">{t('users.fields.name')}<input value={form.name} onChange={set('name')} /></label>
      <label className="field">
        {t('users.fields.role')}
        <select value={form.role} onChange={set('role')} disabled={user.email === me.email}>
          {ROLES.map((k) => <option key={k} value={k}>{t(`users.roles.${k}.label`)}</option>)}
        </select>
        <span className="help">{ROLES.includes(form.role) ? t(`users.roles.${form.role}.what`) : ''}{user.email === me.email ? ` ${t('users.form.ownRole')}` : ''}</span>
      </label>
      <label className="field">
        {isNew ? t('users.form.password') : t('users.form.newPassword')}
        <input type="password" value={form.password} onChange={set('password')} autoComplete="new-password" />
        <span className="help">{isNew ? t('users.form.passwordHelp', { n: options.password_min_length || 8 }) : t('users.form.newPasswordHelp')}</span>
      </label>
      {(isNew || form.password) && (
        <label className="field">
          {t('users.form.passwordAgain')}
          <input type="password" value={form.again} onChange={set('again')} autoComplete="new-password" />
          {form.again && form.again !== form.password && <span className="error small">{t('users.form.passwordMismatch')}</span>}
        </label>
      )}
      {error && <p className="error">{error}</p>}
    </Modal>
  );
}
