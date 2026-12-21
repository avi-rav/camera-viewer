import React, { useEffect, useState } from 'react';
import { api, EVENT_LABELS } from '../../api.js';

const MOTION_TYPES = ['people', 'vehicle', 'animal', 'motion'];

export default function Settings() {
  const [s, setS] = useState(null);
  const [token, setToken] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => { api('/admin/settings').then(setS).catch((e) => setErr(e.message)); }, []);
  if (!s) return <div className="page">{err ? <div className="error">{err}</div> : <span className="muted">טוען…</span>}</div>;

  const set = (group, key, value) => setS({ ...s, [group]: { ...s[group], [key]: value } });
  const num = (group, key) => (e) => set(group, key, e.target.value === '' ? '' : Number(e.target.value));

  const save = async () => {
    setBusy('save'); setErr(''); setMsg('');
    try {
      await api('/admin/settings', { method: 'PUT', body: { ...s, telegram: { ...s.telegram, botToken: token || undefined } } });
      setToken('');
      setS(await api('/admin/settings'));
      setMsg('ההגדרות נשמרו.');
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const testTelegram = async () => {
    setBusy('tg'); setErr(''); setMsg('');
    try {
      await api('/admin/settings/telegram/test', { method: 'POST', body: { chatId: s.telegram.chatId, botToken: token || undefined } });
      setMsg('הודעת בדיקה נשלחה לטלגרם.');
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const toggleType = (t) => {
    const types = s.motion.types.includes(t) ? s.motion.types.filter((x) => x !== t) : [...s.motion.types, t];
    set('motion', 'types', types);
  };

  return (
    <div className="page" style={{ maxWidth: 900 }}>
      <h1>הגדרות</h1>
      {err && <div className="error">{err}</div>}
      {msg && <div className="notice">{msg}</div>}

      <div className="card">
        <h2>התראות בטלגרם</h2>
        <label className="check"><input type="checkbox" checked={s.telegram.enabled} onChange={(e) => set('telegram', 'enabled', e.target.checked)} /> שליחת התראות לטלגרם</label>
        <div className="form-grid" style={{ marginTop: 12 }}>
          <label className="field">טוקן הבוט{s.telegram.hasToken && ' (שמור – ריק = ללא שינוי)'}
            <input className="ltr" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={s.telegram.hasToken ? '••••••••' : '123456:ABC…'} autoComplete="off" />
          </label>
          <label className="field">Chat ID<input className="ltr" value={s.telegram.chatId} onChange={(e) => set('telegram', 'chatId', e.target.value)} placeholder="-100123456789" /></label>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <button onClick={testTelegram} disabled={!!busy || !s.telegram.chatId || (!token && !s.telegram.hasToken)}>{busy === 'tg' ? 'שולח…' : 'שליחת הודעת בדיקה'}</button>
        </div>
        <details style={{ marginTop: 10 }}>
          <summary className="small muted" style={{ cursor: 'pointer' }}>איך מקבלים טוקן ו-Chat ID?</summary>
          <ol className="small muted">
            <li>בטלגרם, פתח שיחה עם ‎@BotFather, שלח <span className="ltr">/newbot</span> ובחר שם. תקבל טוקן.</li>
            <li>שלח הודעה כלשהי לבוט החדש (או הוסף אותו לקבוצה).</li>
            <li>פתח בדפדפן <span className="ltr">https://api.telegram.org/bot&lt;TOKEN&gt;/getUpdates</span> ומצא את <span className="ltr">chat.id</span>.</li>
          </ol>
        </details>
      </div>

      <div className="card">
        <h2>שעות שקטות</h2>
        <p className="muted small">בשעות אלו לא נשלחות הודעות לטלגרם. האירועים עדיין נשמרים ומוצגים באתר.</p>
        <div className="row">
          <label className="check"><input type="checkbox" checked={s.quietHours.enabled} onChange={(e) => set('quietHours', 'enabled', e.target.checked)} /> פעיל</label>
          <label className="row small">משעה <input type="time" value={s.quietHours.start} onChange={(e) => set('quietHours', 'start', e.target.value)} /></label>
          <label className="row small">עד <input type="time" value={s.quietHours.end} onChange={(e) => set('quietHours', 'end', e.target.value)} /></label>
        </div>
      </div>

      <div className="card">
        <h2>התראות תנועה</h2>
        <p className="muted small">ההתראות נשלחות רק ממצלמות שסומן אצלן "התראות תנועה" בדף המכשירים.</p>
        <div className="row">
          {MOTION_TYPES.map((t) => (
            <label key={t} className="check"><input type="checkbox" checked={s.motion.types.includes(t)} onChange={() => toggleType(t)} /> {EVENT_LABELS[t]}</label>
          ))}
        </div>
        <div className="form-grid" style={{ marginTop: 12 }}>
          <label className="field">בדיקה כל (שניות)<input type="number" min="1" max="60" value={s.motion.pollSec} onChange={num('motion', 'pollSec')} /></label>
          <label className="field">מרווח מינימלי בין התראות למצלמה (שניות)<input type="number" min="0" value={s.motion.cooldownSec} onChange={num('motion', 'cooldownSec')} /></label>
        </div>
      </div>

      <div className="card">
        <h2>זיהוי חניות</h2>
        <label className="check"><input type="checkbox" checked={s.parking.enabled} onChange={(e) => set('parking', 'enabled', e.target.checked)} /> זיהוי חניות פעיל</label>
        <div className="form-grid" style={{ marginTop: 12 }}>
          <label className="field">בדיקה כל (שניות)<input type="number" min="2" max="120" value={s.parking.intervalSec} onChange={num('parking', 'intervalSec')} /></label>
          <label className="field">זמן יציבות לפני שינוי מצב (שניות)<input type="number" min="0" max="600" value={s.parking.stableSec} onChange={num('parking', 'stableSec')} /></label>
          <label className="field">סף חפיפה ברירת מחדל (%)
            <input type="number" min="5" max="95" step="5" value={Math.round(s.parking.threshold * 100)} onChange={(e) => set('parking', 'threshold', Number(e.target.value) / 100)} />
          </label>
          <label className="field">רגישות זיהוי רכב (ביטחון מינימלי %)
            <input type="number" min="10" max="90" step="5" value={Math.round(s.parking.confidence * 100)} onChange={(e) => set('parking', 'confidence', Number(e.target.value) / 100)} />
          </label>
          <label className="field">מרווח מינימלי בין התראות לאותה חניה (שניות)<input type="number" min="0" value={s.parking.cooldownSec} onChange={num('parking', 'cooldownSec')} /></label>
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>זמן יציבות ארוך יותר = פחות התראות שווא (רכב שעובר), אבל ההתראה מגיעה מאוחר יותר.</p>
      </div>

      <div className="card">
        <h2>שמירת נתונים</h2>
        <label className="field" style={{ maxWidth: 260 }}>מחיקת אירועים וצילומים אחרי (ימים)
          <input type="number" min="1" max="365" value={s.retention.eventsDays} onChange={num('retention', 'eventsDays')} />
        </label>
        <p className="muted small" style={{ marginBottom: 0 }}>ההקלטות עצמן נשמרות ב-NVR ולא מושפעות מהגדרה זו.</p>
      </div>

      <div className="row" style={{ marginTop: 16 }}>
        <button className="primary" onClick={save} disabled={!!busy}>{busy === 'save' ? 'שומר…' : 'שמירת הגדרות'}</button>
      </div>
    </div>
  );
}
