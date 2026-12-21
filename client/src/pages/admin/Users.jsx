import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useAuth } from '../../App.jsx';
import Modal from '../../components/Modal.jsx';

export default function Users() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState(null);
  const [channels, setChannels] = useState([]);
  const [editing, setEditing] = useState(null);
  const [err, setErr] = useState('');

  const load = useCallback(() => api('/admin/users').then((r) => setUsers(r.users)).catch((e) => setErr(e.message)), []);
  useEffect(() => {
    load();
    api('/channels').then((r) => setChannels(r.channels)).catch(() => {});
  }, [load]);

  const remove = async (u) => {
    if (!confirm(`למחוק את המשתמש "${u.username}"?`)) return;
    try { await api(`/admin/users/${u.id}`, { method: 'DELETE' }); load(); } catch (e) { setErr(e.message); }
  };

  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 14 }}>
        <h1 style={{ margin: 0 }}>משתמשים</h1>
        <div className="spacer" />
        <button className="primary" onClick={() => setEditing({ username: '', role: 'viewer', channels: channels.map((c) => c.id) })}>+ משתמש חדש</button>
      </div>
      {err && <div className="error">{err}</div>}
      <div className="card">
        <table className="table">
          <thead><tr><th>שם משתמש</th><th>תפקיד</th><th>מצלמות</th><th /></tr></thead>
          <tbody>
            {users?.map((u) => (
              <tr key={u.id}>
                <td>{u.username}{u.id === me.id && <span className="muted small"> (אתה)</span>}</td>
                <td>{u.role === 'admin' ? 'מנהל' : 'צופה'}</td>
                <td className="small muted">{u.role === 'admin' ? 'כל המצלמות' : u.channels.length ? channels.filter((c) => u.channels.includes(c.id)).map((c) => c.name).join(', ') : 'אין'}</td>
                <td className="row" style={{ justifyContent: 'end' }}>
                  <button onClick={() => setEditing(u)}>עריכה</button>
                  {u.id !== me.id && <button className="danger" onClick={() => remove(u)}>מחיקה</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">מנהל רואה את כל המצלמות ויכול לשנות הגדרות. צופה רואה רק את המצלמות שהוקצו לו: שידור חי, היסטוריה, אירועים וחניה.</p>
      {editing && <UserForm user={editing} channels={channels} isSelf={editing.id === me.id} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

function UserForm({ user, channels, isSelf, onClose, onSaved }) {
  const isNew = !user.id;
  const [f, setF] = useState({ username: user.username, role: user.role, password: '', channels: user.channels || [] });
  const [err, setErr] = useState('');
  const toggle = (id) => setF({ ...f, channels: f.channels.includes(id) ? f.channels.filter((x) => x !== id) : [...f.channels, id] });
  const save = async () => {
    setErr('');
    try {
      if (isNew) await api('/admin/users', { method: 'POST', body: f });
      else await api(`/admin/users/${user.id}`, { method: 'PUT', body: { role: f.role, channels: f.channels, password: f.password || undefined } });
      onSaved();
    } catch (e) { setErr(e.message); }
  };
  return (
    <Modal title={isNew ? 'משתמש חדש' : `עריכת ${user.username}`} onClose={onClose}>
      <div className="col">
        {isNew && <label className="field">שם משתמש<input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoComplete="off" /></label>}
        <label className="field">{isNew ? 'סיסמה (8 תווים לפחות)' : 'סיסמה חדשה (ריק = ללא שינוי)'}
          <input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" />
        </label>
        <label className="field">תפקיד
          <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} disabled={isSelf}>
            <option value="viewer">צופה</option>
            <option value="admin">מנהל</option>
          </select>
        </label>
        {f.role === 'viewer' && (
          <fieldset style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
            <legend className="small muted">מצלמות מורשות</legend>
            <div className="col" style={{ gap: 6 }}>
              {channels.map((c) => (
                <label key={c.id} className="check"><input type="checkbox" checked={f.channels.includes(c.id)} onChange={() => toggle(c.id)} /> {c.name}</label>
              ))}
              {!channels.length && <span className="muted small">אין מצלמות מוגדרות</span>}
            </div>
          </fieldset>
        )}
        {err && <div className="error">{err}</div>}
        <div className="row"><button className="primary" onClick={save}>שמירה</button><button onClick={onClose}>ביטול</button></div>
      </div>
    </Modal>
  );
}
