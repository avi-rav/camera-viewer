import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, dayStartOf, EVENT_LABELS, fmtTime, isoDay } from '../api.js';
import VideoPlayer from '../components/VideoPlayer.jsx';
import Timeline from '../components/Timeline.jsx';
import Calendar from '../components/Calendar.jsx';

const toHms = (ts) => fmtTime(ts, true);
function fromHms(dayStart, s) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m) return null;
  return dayStart + (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0)) * 1000;
}

export default function Playback() {
  const [params, setParams] = useSearchParams();
  const [channels, setChannels] = useState([]);
  const chId = Number(params.get('ch')) || null;
  const date = params.get('date') || isoDay();
  const dayStart = dayStartOf(date);
  const [data, setData] = useState({ files: [], events: [] });
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [play, setPlay] = useState(null); // { stream, startTs, fileEnd }
  const [pos, setPos] = useState(null);
  const [quality, setQuality] = useState('main');
  const [clip, setClip] = useState({ from: '', to: '' });
  const [downloading, setDownloading] = useState(false);
  const base = useRef(null);
  const playRef = useRef(null);
  playRef.current = play;

  useEffect(() => {
    api('/channels').then((r) => {
      const hist = r.channels.filter((c) => c.history);
      setChannels(hist);
      if (!chId && hist.length) setParams({ ch: String(hist[0].id), date }, { replace: true });
    }).catch((e) => setErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!chId) return;
    setLoading(true);
    setErr('');
    api(`/playback/${chId}/files?date=${date}`)
      .then((r) => setData(r))
      .catch((e) => { setErr(e.message); setData({ files: [], events: [] }); })
      .finally(() => setLoading(false));
  }, [chId, date]);

  const stop = useCallback(() => {
    const p = playRef.current;
    if (p) api(`/playback/stream/${p.stream}`, { method: 'DELETE' }).catch(() => {});
    setPlay(null);
    setPos(null);
  }, []);
  useEffect(() => () => stop(), [stop, chId, date]);

  const start = useCallback(async (ts) => {
    setErr('');
    try {
      const r = await api(`/playback/${chId}/start`, { method: 'POST', body: { ts: Math.round(ts), quality, previous: playRef.current?.stream } });
      base.current = null;
      setPlay(r);
      setPos(r.startTs);
      setClip({ from: toHms(r.startTs), to: toHms(Math.min(r.startTs + 120000, dayStart + 86399000)) });
    } catch (e) {
      setErr(e.message);
    }
  }, [chId, quality, dayStart]);

  // מעקב אחר המיקום: זמן ההתחלה + הזמן שעבר בווידאו
  const onVideo = useCallback((video) => {
    video.addEventListener('timeupdate', () => {
      const p = playRef.current;
      if (!p) return;
      if (base.current == null) base.current = video.currentTime;
      const t = p.startTs + (video.currentTime - base.current) * 1000;
      setPos(t);
      // סוף הקובץ – ממשיכים אוטומטית לקובץ הבא
      if (t >= p.fileEnd - 1500 && !p.advancing) {
        p.advancing = true;
        start(p.fileEnd + 1000);
      }
    });
  }, [start]);

  const setChannel = (id) => setParams({ ch: String(id), date });
  const setDate = (d) => setParams({ ch: String(chId), date: d });
  const jump = (sec) => pos && start(pos + sec * 1000);

  const download = () => {
    const from = fromHms(dayStart, clip.from);
    const to = fromHms(dayStart, clip.to);
    if (!from || !to || to <= from) return setErr('טווח הורדה לא תקין (פורמט HH:MM:SS)');
    if (to - from > 30 * 60000) return setErr('ניתן להוריד עד 30 דקות בכל פעם');
    setDownloading(true);
    const a = document.createElement('a');
    a.href = `/api/playback/${chId}/download?start=${from}&end=${to}`;
    a.click();
    setTimeout(() => setDownloading(false), 8000);
  };

  // פתיחה מקישור עם ts (למשל מדף האירועים)
  const tsParam = Number(params.get('ts'));
  useEffect(() => {
    if (tsParam && chId && data.files.length && !play) start(tsParam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tsParam, data.files.length]);

  if (!channels.length) {
    return <div className="page"><div className="card">{err ? <div className="error">{err}</div> : <p className="muted">אין מצלמות עם היסטוריית הקלטות (נדרש מכשיר Reolink).</p>}</div></div>;
  }

  const recordedMs = data.files.reduce((a, f) => a + (f.end - f.start), 0);

  return (
    <div className="page wide">
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 280px', gap: 16 }} className="pb-layout">
        <div className="col" style={{ gap: 12 }}>
          <div className="toolbar" style={{ margin: 0 }}>
            <select value={chId || ''} onChange={(e) => setChannel(e.target.value)} aria-label="מצלמה">
              {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <input type="date" value={date} max={isoDay()} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="תאריך" />
            <div className="seg">
              <button className={quality === 'main' ? 'on' : ''} onClick={() => setQuality('main')}>איכות גבוהה</button>
              <button className={quality === 'sub' ? 'on' : ''} onClick={() => setQuality('sub')}>חסכוני</button>
            </div>
            {loading && <span className="muted small">טוען הקלטות…</span>}
            {!loading && <span className="muted small">{data.files.length} קטעים · {Math.round(recordedMs / 3600000 * 10) / 10} שעות מוקלטות</span>}
          </div>
          {err && <div className="error">{err}</div>}
          <div className="player-box">
            {play
              ? <VideoPlayer key={play.stream} stream={play.stream} mode="mse,webrtc" controls={false} onVideo={onVideo} />
              : <div className="placeholder">בחר נקודה על ציר הזמן כדי לנגן</div>}
          </div>
          {/* אותו כיוון כמו ציר הזמן: מוקדם משמאל, מאוחר מימין */}
          <div className="row" style={{ direction: 'ltr', justifyContent: 'center' }}>
            <button onClick={() => jump(-60)} disabled={!play}>⏪ דקה</button>
            <button onClick={() => jump(-10)} disabled={!play}>‹ 10 שנ׳</button>
            <strong className="ltr" style={{ minWidth: 90, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{pos ? fmtTime(pos, true) : '--:--:--'}</strong>
            <button onClick={() => jump(10)} disabled={!play}>10 שנ׳ ›</button>
            <button onClick={() => jump(60)} disabled={!play}>דקה ⏩</button>
            <button onClick={stop} disabled={!play}>■ עצירה</button>
          </div>
          <Timeline dayStart={dayStart} files={data.files} events={data.events} cursor={pos} onSeek={start} />
          <div className="card">
            <h3>הורדת קטע וידאו</h3>
            <div className="row">
              <label className="field">משעה<input className="ltr" value={clip.from} onChange={(e) => setClip({ ...clip, from: e.target.value })} placeholder="HH:MM:SS" size={9} /></label>
              <label className="field">עד שעה<input className="ltr" value={clip.to} onChange={(e) => setClip({ ...clip, to: e.target.value })} placeholder="HH:MM:SS" size={9} /></label>
              <button className="primary" style={{ alignSelf: 'end' }} onClick={download} disabled={!clip.from || downloading}>
                {downloading ? 'מכין קובץ…' : 'הורדה (MP4)'}
              </button>
            </div>
            <p className="muted small" style={{ marginBottom: 0 }}>עד 30 דקות. הכנת הקובץ יכולה לקחת זמן, תלוי במהירות החיבור ל-NVR.</p>
          </div>
        </div>
        <aside className="col" style={{ gap: 14 }}>
          <div className="card"><Calendar channelId={chId} value={date} onChange={setDate} /></div>
          <div className="card">
            <h3>אירועים ביום זה ({data.events.length})</h3>
            <div className="ev-list">
              {!data.events.length && <p className="muted small">אין אירועים</p>}
              {data.events.map((e) => (
                <div key={e.id} className="ev-item" onClick={() => start(e.ts - 5000)} role="button" tabIndex={0}
                  onKeyDown={(k) => k.key === 'Enter' && start(e.ts - 5000)}>
                  {e.snapshot ? <img className="thumb" style={{ width: 64 }} src={`/api/events/${e.id}/snapshot.jpg`} alt="" loading="lazy" /> : null}
                  <div className="col" style={{ gap: 2 }}>
                    <span>{EVENT_LABELS[e.type] || e.type}</span>
                    <span className="muted small ltr">{fmtTime(e.ts, true)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
      <style>{'@media (max-width: 900px) { .pb-layout { grid-template-columns: 1fr !important; } }'}</style>
    </div>
  );
}
