import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, isoDay } from '../api.js';
import { useAuth } from '../App.jsx';
import VideoPlayer from '../components/VideoPlayer.jsx';
import PtzPad from '../components/PtzPad.jsx';
import { useSse } from '../components/Notifications.jsx';

const LAYOUTS = [1, 4, 9, 16];

function downloadSnapshot(id) {
  const a = document.createElement('a');
  a.href = `/api/channels/${id}/snapshot.jpg?q=main&download=1`;
  a.click();
}

export default function LiveGrid() {
  const { isAdmin } = useAuth();
  const [channels, setChannels] = useState(null);
  const [err, setErr] = useState('');
  const [layout, setLayout] = useState(() => Number(localStorage.getItem('cv-layout')) || 4);
  const [page, setPage] = useState(0);
  const [focus, setFocus] = useState(null);

  const load = useCallback(() => api('/channels').then((r) => setChannels(r.channels)).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);

  // עדכון מונה החניות בזמן אמת
  useSse('parking-state', (d) => setChannels((list) => list?.map((c) => (c.id === d.channelId
    ? { ...c, parking: { total: d.total, free: d.free, occupied: d.occupied, unknown: d.unknown } } : c))));

  const setLayoutSaved = (n) => { setLayout(n); setPage(0); localStorage.setItem('cv-layout', String(n)); };

  if (err) return <div className="page"><div className="error">{err}</div></div>;
  if (!channels) return <div className="page muted">טוען…</div>;
  if (!channels.length) {
    return (
      <div className="page">
        <div className="card">
          <h2>אין מצלמות להצגה</h2>
          {isAdmin
            ? <p>הוסף את ה-NVR בדף <Link to="/admin/devices">מכשירים</Link>.</p>
            : <p className="muted">עדיין לא הוקצו לך מצלמות. פנה למנהל המערכת.</p>}
        </div>
      </div>
    );
  }

  const pages = Math.ceil(channels.length / layout);
  const visible = channels.slice(page * layout, page * layout + layout);
  const cols = Math.sqrt(layout);
  const cells = [...visible, ...Array(Math.max(0, layout - visible.length)).fill(null)];

  return (
    <div className="page wide">
      <div className="toolbar">
        <div className="seg" role="group" aria-label="פריסה">
          {LAYOUTS.map((n) => (
            <button key={n} className={layout === n ? 'on' : ''} onClick={() => setLayoutSaved(n)}>{n === 1 ? '1' : `${Math.sqrt(n)}×${Math.sqrt(n)}`}</button>
          ))}
        </div>
        {pages > 1 && (
          <div className="row">
            <button onClick={() => setPage((p) => (p - 1 + pages) % pages)}>הקודם</button>
            <span className="muted small">עמוד {page + 1} מתוך {pages}</span>
            <button onClick={() => setPage((p) => (p + 1) % pages)}>הבא</button>
          </div>
        )}
        <div className="spacer" />
        <span className="muted small">לחיצה כפולה על מצלמה – מסך מלא</span>
      </div>
      <div className="video-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
        {cells.map((c, i) => (c ? (
          <div key={c.id} className="tile" onDoubleClick={() => setFocus(c)}>
            <VideoPlayer stream={layout === 1 ? c.streams.main : c.streams.sub} mode={layout === 1 ? 'mse,webrtc' : 'webrtc,mse'} />
            <div className="tile-bar">
              <span className="live-dot" aria-hidden="true" />
              <strong>{c.name}</strong>
              <span className="spacer" />
              {c.parking && (
                <span className="badge parking-badge" title="חניות פנויות">
                  🅿️ פנויות {c.parking.free}/{c.parking.total}
                </span>
              )}
            </div>
            <div className="tile-actions">
              <button className="icon" title="צילום מסך" onClick={() => downloadSnapshot(c.id)}>📷</button>
              <button className="icon" title="מסך מלא" onClick={() => setFocus(c)}>⛶</button>
            </div>
          </div>
        ) : <div key={`e${i}`} className="tile empty">—</div>))}
      </div>
      {focus && <FocusView channel={channels.find((c) => c.id === focus.id) || focus} onClose={() => setFocus(null)} />}
    </div>
  );
}

function FocusView({ channel, onClose }) {
  const navigate = useNavigate();
  const [quality, setQuality] = useState('main');
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="focus-overlay">
      <div className="focus-head">
        <strong>{channel.name}</strong>
        <span className="muted small">{channel.device_name}</span>
        {channel.parking && <span className="badge">🅿️ פנויות {channel.parking.free}/{channel.parking.total}</span>}
        <div className="spacer" />
        <div className="seg">
          <button className={quality === 'main' ? 'on' : ''} onClick={() => setQuality('main')}>איכות גבוהה</button>
          <button className={quality === 'sub' ? 'on' : ''} onClick={() => setQuality('sub')}>חסכוני</button>
        </div>
        <button onClick={() => downloadSnapshot(channel.id)}>📷 צילום מסך</button>
        {channel.history && <button onClick={() => navigate(`/playback?ch=${channel.id}&date=${isoDay()}`)}>היסטוריה</button>}
        <button onClick={onClose}>✕ סגירה</button>
      </div>
      <div className="focus-body">
        <div className="focus-video">
          <VideoPlayer stream={channel.streams[quality]} mode={quality === 'main' ? 'mse,webrtc' : 'webrtc,mse'} controls />
        </div>
        {channel.ptz && <aside className="focus-side"><PtzPad channelId={channel.id} /></aside>}
      </div>
    </div>
  );
}
