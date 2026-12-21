import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api.js';
import Login from './pages/Login.jsx';
import LiveGrid from './pages/LiveGrid.jsx';
import Playback from './pages/Playback.jsx';
import Events from './pages/Events.jsx';
import Health from './pages/Health.jsx';
import Parking from './pages/Parking.jsx';
import Devices from './pages/admin/Devices.jsx';
import Users from './pages/admin/Users.jsx';
import Settings from './pages/admin/Settings.jsx';
import ParkingZones from './pages/admin/ParkingZones.jsx';
import Notifications from './components/Notifications.jsx';
import Modal from './components/Modal.jsx';

const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

export default function App() {
  const [state, setState] = useState(null); // { needsSetup, user }

  const refresh = useCallback(() => api('/auth/state').then(setState).catch(() => setState({ needsSetup: false, user: null })), []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const lost = () => setState((s) => (s ? { ...s, user: null } : s));
    window.addEventListener('auth-lost', lost);
    return () => window.removeEventListener('auth-lost', lost);
  }, []);

  if (!state) return <div className="login-wrap muted">טוען…</div>;
  if (!state.user) return <Login needsSetup={state.needsSetup} onDone={refresh} />;

  const user = state.user;
  const isAdmin = user.role === 'admin';
  const logout = async () => { await api('/auth/logout', { method: 'POST' }); refresh(); };

  return (
    <AuthCtx.Provider value={{ user, isAdmin, logout }}>
      <TopBar user={user} isAdmin={isAdmin} logout={logout} />
      <Routes>
        <Route path="/" element={<LiveGrid />} />
        <Route path="/playback" element={<Playback />} />
        <Route path="/parking" element={<Parking />} />
        <Route path="/events" element={<Events />} />
        <Route path="/health" element={<Health />} />
        {isAdmin && <Route path="/admin/devices" element={<Devices />} />}
        {isAdmin && <Route path="/admin/parking" element={<ParkingZones />} />}
        {isAdmin && <Route path="/admin/users" element={<Users />} />}
        {isAdmin && <Route path="/admin/settings" element={<Settings />} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Notifications />
    </AuthCtx.Provider>
  );
}

function TopBar({ user, isAdmin, logout }) {
  const [pwOpen, setPwOpen] = useState(false);
  return (
    <header className="topbar">
      <div className="brand"><span className="brand-dot" />מצלמות</div>
      <nav className="nav">
        <NavLink to="/" end>שידור חי</NavLink>
        <NavLink to="/playback">היסטוריה</NavLink>
        <NavLink to="/parking">חניה</NavLink>
        <NavLink to="/events">אירועים</NavLink>
        <NavLink to="/health">מצב מערכת</NavLink>
        {isAdmin && <>
          <span className="muted" style={{ margin: '0 6px' }}>|</span>
          <NavLink to="/admin/devices">מכשירים</NavLink>
          <NavLink to="/admin/parking">סימון חניות</NavLink>
          <NavLink to="/admin/users">משתמשים</NavLink>
          <NavLink to="/admin/settings">הגדרות</NavLink>
        </>}
      </nav>
      <div className="spacer" />
      <span className="muted small">{user.username}</span>
      <button className="ghost small" onClick={() => setPwOpen(true)}>שינוי סיסמה</button>
      <button className="ghost small" onClick={logout}>יציאה</button>
      {pwOpen && <ChangePassword onClose={() => setPwOpen(false)} />}
    </header>
  );
}

function ChangePassword({ onClose }) {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (password !== password2) return setErr('הסיסמאות אינן תואמות');
    try {
      await api('/auth/password', { method: 'POST', body: { current, password } });
      setDone(true);
    } catch (ex) { setErr(ex.message); }
  };
  return (
    <Modal title="שינוי סיסמה" onClose={onClose}>
      {done ? <p className="ok">הסיסמה עודכנה.</p> : (
        <form className="col" onSubmit={submit}>
          <label className="field">סיסמה נוכחית<input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" /></label>
          <label className="field">סיסמה חדשה (8 תווים לפחות)<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label>
          <label className="field">אימות סיסמה<input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" /></label>
          {err && <div className="error">{err}</div>}
          <div className="row"><button className="primary">שמירה</button></div>
        </form>
      )}
    </Modal>
  );
}
