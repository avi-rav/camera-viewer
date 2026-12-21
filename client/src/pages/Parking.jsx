import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtTime, isoDay, timeAgo } from '../api.js';
import { useAuth } from '../App.jsx';
import { useSse } from '../components/Notifications.jsx';
import HourlyChart from '../components/HourlyChart.jsx';

export default function Parking() {
  const { isAdmin } = useAuth();
  const [status, setStatus] = useState(null);
  const [err, setErr] = useState('');

  const load = useCallback(() => api('/parking/status').then(setStatus).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useSse('parking-state', (d) => setStatus((s) => s && ({
    ...s,
    channels: s.channels.map((c) => (c.channelId === d.channelId ? { ...c, total: d.total, free: d.free, occupied: d.occupied, unknown: d.unknown } : c)),
  })));

  if (err) return <div className="page"><div className="error">{err}</div></div>;
  if (!status) return <div className="page muted">טוען…</div>;

  return (
    <div className="page">
      <h1>חניה</h1>
      {!status.enabled && <div className="warn-box" style={{ marginBottom: 14 }}>זיהוי החניות כבוי. {isAdmin && <Link to="/admin/settings">להפעלה בהגדרות</Link>}</div>}
      {!status.channels.length && (
        <div className="card">
          <p>עדיין לא סומנו חניות.</p>
          {isAdmin ? <p>סמן את החניות על תמונת המצלמה בדף <Link to="/admin/parking">סימון חניות</Link>.</p> : <p className="muted">פנה למנהל המערכת.</p>}
        </div>
      )}
      {status.channels.map((c) => <ChannelParking key={c.channelId} summary={c} />)}
    </div>
  );
}

function ChannelParking({ summary }) {
  const id = summary.channelId;
  const [view, setView] = useState(null);
  const [frameTs, setFrameTs] = useState(Date.now());
  const [date, setDate] = useState(isoDay());
  const [hist, setHist] = useState(null);

  const loadView = useCallback(() => api(`/parking/channel/${id}`).then(setView).catch(() => {}), [id]);
  useEffect(() => {
    loadView();
    const t = setInterval(() => { loadView(); setFrameTs(Date.now()); }, 10000);
    return () => clearInterval(t);
  }, [loadView]);
  useEffect(() => {
    setHist(null);
    api(`/parking/channel/${id}/history?date=${date}`).then(setHist).catch(() => {});
  }, [id, date, summary.free]);

  const spots = view?.live.spots || [];
  return (
    <div className="card">
      <div className="row" style={{ alignItems: 'flex-end', marginBottom: 12 }}>
        <div className="col" style={{ gap: 4 }}>
          <span className="muted">{summary.name}</span>
          <div className="row" style={{ alignItems: 'baseline' }}>
            <span className="big-num" style={{ color: 'var(--text-primary)' }}>{summary.free}</span>
            <span className="muted" style={{ fontSize: 18 }}>פנויות מתוך {summary.total}</span>
          </div>
          {summary.unknown > 0 && <span className="small muted">{summary.unknown} חניות עדיין בבדיקה</span>}
        </div>
        <div className="spacer" />
        {view?.live.ts && <span className="small muted">עודכן {timeAgo(view.live.ts)}</span>}
        {view?.live.error && <span className="error small">{view.live.error}</span>}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 3fr) minmax(220px, 1fr)', gap: 14 }} className="pk-layout">
        <img className="frame-img" src={`/api/parking/channel/${id}/frame.jpg?t=${frameTs}`} alt={`תמונת חניה – ${summary.name}`} />
        <div className="col">
          {spots.map((s) => (
            <div key={s.id} className="spot-chip">
              <span className={`status-dot ${s.state === false ? 'good' : s.state === true ? 'bad' : 'unknown'}`} aria-hidden="true" />
              <strong>{s.name}</strong>
              <span className="spacer" />
              <span>{s.state === false ? 'פנויה' : s.state === true ? 'תפוסה' : 'בבדיקה'}</span>
              {s.pending && <span className="muted small">(משתנה…)</span>}
            </div>
          ))}
        </div>
      </div>
      <div className="row" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>היסטוריה</h3>
        <input type="date" value={date} max={isoDay()} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="תאריך" />
      </div>
      {hist && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(240px, 1fr)', gap: 18, marginTop: 10 }} className="pk-layout">
          <HourlyChart hourly={hist.hourly} total={hist.total} />
          <div className="ev-list">
            <table className="table">
              <thead><tr><th>שעה</th><th>חניה</th><th>שינוי</th></tr></thead>
              <tbody>
                {!hist.log.length && <tr><td colSpan="3" className="muted">אין שינויים</td></tr>}
                {[...hist.log].reverse().map((l, i) => (
                  <tr key={i}>
                    <td className="ltr" style={{ textAlign: 'start' }}>{fmtTime(l.ts, true)}</td>
                    <td>{l.spot}</td>
                    <td><span className={`status-dot ${l.occupied ? 'bad' : 'good'}`} aria-hidden="true" /> {l.occupied ? 'נתפסה' : 'התפנתה'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <style>{'@media (max-width: 900px) { .pk-layout { grid-template-columns: 1fr !important; } }'}</style>
    </div>
  );
}
