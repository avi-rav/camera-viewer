import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, EVENT_LABELS, fmtDateTime, isoDay, dayStartOf } from '../api.js';
import Modal from '../components/Modal.jsx';
import { useSse } from '../components/Notifications.jsx';

const TYPE_GROUPS = {
  '': 'כל הסוגים',
  'people,vehicle,animal,motion,face,package': 'תנועה וזיהוי',
  'parking_free,parking_taken': 'חניה',
  'offline,online': 'חיבור',
};

export default function Events() {
  const navigate = useNavigate();
  const [channels, setChannels] = useState([]);
  const [filters, setFilters] = useState({ channel: '', type: '', from: isoDay(Date.now() - 86400000), to: isoDay() });
  const [events, setEvents] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(null);

  useEffect(() => { api('/channels').then((r) => setChannels(r.channels)).catch(() => {}); }, []);

  const load = useCallback(() => {
    const from = dayStartOf(filters.from);
    const to = dayStartOf(filters.to) + 86400000;
    const q = new URLSearchParams({ from, to, limit: 500 });
    if (filters.channel) q.set('channel', filters.channel);
    if (filters.type) q.set('type', filters.type);
    api(`/events?${q}`).then((r) => { setEvents(r.events); setErr(''); }).catch((e) => setErr(e.message));
  }, [filters]);
  useEffect(() => { load(); }, [load]);
  useSse('motion', load);
  useSse('parking', load);

  const set = (k) => (e) => setFilters({ ...filters, [k]: e.target.value });
  const historyChannels = new Set(channels.filter((c) => c.history).map((c) => c.id));
  const goPlayback = (e) => navigate(`/playback?ch=${e.channel_id}&date=${isoDay(e.ts)}&ts=${e.ts - 5000}`);

  return (
    <div className="page">
      <h1>אירועים</h1>
      <div className="toolbar">
        <select value={filters.channel} onChange={set('channel')} aria-label="מצלמה">
          <option value="">כל המצלמות</option>
          {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={filters.type} onChange={set('type')} aria-label="סוג">
          {Object.entries(TYPE_GROUPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label className="row small muted">מתאריך <input type="date" value={filters.from} onChange={set('from')} /></label>
        <label className="row small muted">עד <input type="date" value={filters.to} onChange={set('to')} /></label>
        <button onClick={load}>רענון</button>
      </div>
      {err && <div className="error">{err}</div>}
      <div className="card">
        {!events ? <p className="muted">טוען…</p> : !events.length ? <p className="muted">אין אירועים בטווח שנבחר.</p> : (
          <table className="table">
            <thead><tr><th style={{ width: 110 }}>צילום</th><th>סוג</th><th>מצלמה</th><th>זמן</th><th>פרטים</th><th /></tr></thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td>{e.snapshot
                    ? <img className="thumb" src={`/api/events/${e.id}/snapshot.jpg`} alt={`צילום ${EVENT_LABELS[e.type] || ''}`} loading="lazy" style={{ cursor: 'zoom-in' }} onClick={() => setOpen(e)} />
                    : <span className="muted small">—</span>}</td>
                  <td>{EVENT_LABELS[e.type] || e.type}</td>
                  <td>{e.channel_name || e.device_name || '—'}</td>
                  <td className="ltr" style={{ textAlign: 'start' }}>{fmtDateTime(e.ts)}</td>
                  <td className="small muted">
                    {e.details?.spot && `${e.details.spot} · פנויות ${e.details.free}/${e.details.total}`}
                    {e.details?.error && e.details.error}
                    {e.end_ts && `משך ${Math.max(1, Math.round((e.end_ts - e.ts) / 1000))} שנ׳`}
                  </td>
                  <td>{e.channel_id && historyChannels.has(e.channel_id) && <button onClick={() => goPlayback(e)}>▶ הקלטה</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {open && (
        <Modal title={`${EVENT_LABELS[open.type] || open.type} – ${open.channel_name || ''}`} onClose={() => setOpen(null)} wide>
          <img src={`/api/events/${open.id}/snapshot.jpg`} alt="" className="frame-img" />
          <div className="row" style={{ marginTop: 10 }}>
            <span className="muted ltr">{fmtDateTime(open.ts)}</span>
            <div className="spacer" />
            {historyChannels.has(open.channel_id) && <button className="primary" onClick={() => goPlayback(open)}>צפייה בהקלטה</button>}
          </div>
        </Modal>
      )}
    </div>
  );
}
