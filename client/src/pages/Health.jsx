import React, { useEffect, useState } from 'react';
import { api, timeAgo } from '../api.js';
import { useAuth } from '../App.jsx';

function Dot({ ok }) {
  const cls = ok === true ? 'good' : ok === false ? 'bad' : 'unknown';
  return <span className={`status-dot ${cls}`} aria-hidden="true" />;
}
const stateText = (ok, yes, no) => (ok === true ? yes : ok === false ? no : 'לא ידוע');

export default function Health() {
  const { isAdmin } = useAuth();
  const [h, setH] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = (refresh) => {
    setBusy(true);
    api(`/health${refresh ? '?refresh=1' : ''}`).then((r) => { setH(r); setErr(''); }).catch((e) => setErr(e.message)).finally(() => setBusy(false));
  };
  useEffect(() => {
    load(false);
    const t = setInterval(() => load(false), 30000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 14 }}>
        <h1 style={{ margin: 0 }}>מצב מערכת</h1>
        <div className="spacer" />
        {h?.checkedAt ? <span className="muted small">נבדק {timeAgo(h.checkedAt)}</span> : null}
        <button onClick={() => load(true)} disabled={busy}>{busy ? 'בודק…' : 'בדוק עכשיו'}</button>
      </div>
      {err && <div className="error">{err}</div>}
      {isAdmin && h && (
        <div className="card row">
          <Dot ok={h.go2rtc} /> שרת הווידאו (go2rtc): {h.go2rtc ? 'פועל' : 'לא פועל – בדוק שהורץ scripts\\setup.ps1'}
        </div>
      )}
      {isAdmin && h?.neolink && (
        <div className="card" style={{ marginTop: 10 }}>
          <div className="row">
            <Dot ok={h.neolink.ok && !h.neolink.fatal ? (h.neolink.running ? true : null) : false} />
            <strong>חיבור לפי UID (Neolink, ניסיוני):</strong>
            <span>{!h.neolink.ok ? 'חסרה התקנה' : h.neolink.fatal ? 'נעצר' : h.neolink.running ? 'פועל' : 'לא פועל'}</span>
          </div>
          {h.neolink.missing.map((m) => <div key={m} className="error small" style={{ marginTop: 8 }}>{m}</div>)}
          {h.neolink.fatal && <div className="error small" style={{ marginTop: 8 }}>{h.neolink.fatal}. תקן בעריכת המכשיר – Neolink יופעל מחדש אחרי השמירה.</div>}
          {h.neolink.log?.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary className="small">לוג אחרון</summary>
              <pre className="ltr small" style={{ whiteSpace: 'pre-wrap', maxHeight: 260, overflow: 'auto', textAlign: 'left' }}>{h.neolink.log.join('\n')}</pre>
            </details>
          )}
        </div>
      )}
      {h && !h.devices.length &&<div className="card muted">אין מכשירים פעילים.</div>}
      <div className="grid2" style={{ marginTop: 14 }}>
        {h?.devices.map((d) => (
          <div key={d.id} className="card">
            <div className="row">
              <Dot ok={d.online} />
              <h2 style={{ margin: 0 }}>{d.name}</h2>
              <span className="badge">{stateText(d.online, 'מחובר', 'מנותק')}</span>
            </div>
            {isAdmin && <p className="muted small">{[d.model, d.firmware && `קושחה ${d.firmware}`, d.host].filter(Boolean).join(' · ')}</p>}
            {d.error && <div className="error small">{d.error}</div>}
            {d.warning && <div className="warn-box small" style={{ marginTop: 8 }}>⚠️ {d.warning}</div>}
            {d.hdd?.map((x) => (
              <div key={x.number} className="col" style={{ gap: 4, marginTop: 10 }}>
                <div className="row small"><span>דיסק {x.number + 1} ({x.type})</span><div className="spacer" /><span className="muted">{x.usedPercent}% בשימוש מתוך {x.capacityGB.toLocaleString()} GB</span></div>
                <div className="hdd-bar" role="img" aria-label={`${x.usedPercent}% בשימוש`}><div style={{ width: `${x.usedPercent}%` }} /></div>
              </div>
            ))}
            {d.channels?.length > 0 && (
              <table className="table" style={{ marginTop: 12 }}>
                <thead><tr><th>מצלמה</th><th>מחוברת ל-NVR</th><th>זרם</th><th>צופים</th></tr></thead>
                <tbody>
                  {d.channels.map((c) => (
                    <tr key={c.id}>
                      <td>{c.name}</td>
                      <td><Dot ok={c.cameraOnline} /> {stateText(c.cameraOnline, 'כן', 'לא')}</td>
                      <td><Dot ok={c.streamActive ? true : null} /> {c.streamActive ? 'פעיל' : 'לא בצפייה'}</td>
                      <td>{c.viewers ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
