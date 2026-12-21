import React, { useState } from 'react';
import { api } from '../api.js';

export default function Login({ needsSetup, onDone }) {
  const [username, setUsername] = useState(needsSetup ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (needsSetup && password !== password2) return setErr('הסיסמאות אינן תואמות');
    setBusy(true);
    try {
      await api(needsSetup ? '/auth/setup' : '/auth/login', { method: 'POST', body: { username, password } });
      onDone();
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="card login-card col" onSubmit={submit}>
        <div className="brand" style={{ fontSize: 20, marginBottom: 6 }}><span className="brand-dot" />מצלמות</div>
        {needsSetup ? (
          <p className="muted small" style={{ margin: 0 }}>הפעלה ראשונה: צור משתמש מנהל. איתו תגדיר את ה-NVR ואת שאר המשתמשים.</p>
        ) : null}
        <label className="field">שם משתמש
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus />
        </label>
        <label className="field">סיסמה{needsSetup && ' (8 תווים לפחות)'}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={needsSetup ? 'new-password' : 'current-password'} />
        </label>
        {needsSetup && (
          <label className="field">אימות סיסמה
            <input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" />
          </label>
        )}
        {err && <div className="error">{err}</div>}
        <button className="primary" disabled={busy}>{needsSetup ? 'יצירת מנהל' : 'כניסה'}</button>
      </form>
    </div>
  );
}
