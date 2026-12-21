import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';

let tmpId = -1;

/**
 * עורך חניות: לוחצים על התמונה כדי להוסיף נקודות לחניה החדשה, "סיום" סוגר את הפוליגון.
 * אפשר לגרור נקודות קיימות. "בדיקת זיהוי" מריצה את המודל ומראה רכבים וחפיפה לכל חניה.
 */
export default function ParkingZones() {
  const [channels, setChannels] = useState([]);
  const [chId, setChId] = useState(null);
  const [spots, setSpots] = useState([]);
  const [draft, setDraft] = useState([]);
  const [selected, setSelected] = useState(null);
  const [img, setImg] = useState(null);
  const [det, setDet] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const svgRef = useRef(null);
  const drag = useRef(null);

  useEffect(() => {
    api('/channels').then((r) => {
      setChannels(r.channels);
      if (r.channels.length) setChId(r.channels[0].id);
    }).catch((e) => setErr(e.message));
  }, []);

  const load = useCallback(async () => {
    if (!chId) return;
    setErr(''); setMsg(''); setDet(null); setDraft([]); setSelected(null); setDirty(false);
    try {
      const r = await api(`/parking/channel/${chId}`);
      setSpots(r.spots);
      setImg(`/api/parking/channel/${chId}/frame.jpg?raw=1&fresh=1&t=${Date.now()}`);
    } catch (e) { setErr(e.message); }
  }, [chId]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const warn = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const point = (e) => {
    const r = svgRef.current.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    ].map((v) => Math.round(v * 10000) / 10000);
  };

  const onSvgClick = (e) => {
    if (drag.current?.moved) return;
    setDraft((d) => [...d, point(e)]);
    setSelected(null);
  };

  const finishDraft = () => {
    if (draft.length < 3) return setErr('חניה צריכה לפחות 3 נקודות');
    const nums = spots.map((s) => Number(String(s.name).replace(/\D/g, ''))).filter(Boolean);
    const next = (nums.length ? Math.max(...nums) : 0) + 1;
    const s = { id: tmpId--, name: `חניה ${next}`, polygon: draft, notify: true, threshold: null };
    setSpots((list) => [...list, s]);
    setDraft([]);
    setSelected(s.id);
    setDirty(true);
    setErr('');
  };

  const updateSpot = (id, patch) => { setSpots((list) => list.map((s) => (s.id === id ? { ...s, ...patch } : s))); setDirty(true); };
  const removeSpot = (id) => { setSpots((list) => list.filter((s) => s.id !== id)); setDirty(true); if (selected === id) setSelected(null); };

  const onPointerMove = (e) => {
    if (!drag.current) return;
    const { spotId, idx } = drag.current;
    drag.current.moved = true;
    const p = point(e);
    setSpots((list) => list.map((s) => (s.id === spotId ? { ...s, polygon: s.polygon.map((pt, i) => (i === idx ? p : pt)) } : s)));
    setDirty(true);
  };
  const endDrag = () => { setTimeout(() => { drag.current = null; }, 0); };

  const save = async () => {
    setBusy('save'); setErr(''); setMsg('');
    try {
      const r = await api(`/parking/channel/${chId}/spots`, {
        method: 'PUT',
        body: { spots: spots.map((s) => ({ ...s, id: s.id > 0 ? s.id : undefined })) },
      });
      setSpots(r.spots);
      setDirty(false);
      setMsg('נשמר. הזיהוי יתחיל בסבב הבא (תוך כמה שניות).');
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  };

  const testDetect = async () => {
    setBusy('detect'); setErr('');
    try {
      const r = await api(`/parking/channel/${chId}/detect`, { method: 'POST', body: {} });
      setDet(r);
      setImg(`/api/parking/channel/${chId}/frame.jpg?raw=1&t=${Date.now()}`);
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  };

  const overlapFor = (id) => det?.spots.find((s) => s.id === id);

  return (
    <div className="page wide">
      <div className="row" style={{ marginBottom: 14 }}>
        <h1 style={{ margin: 0 }}>סימון חניות</h1>
        <select value={chId || ''} onChange={(e) => { if (!dirty || confirm('יש שינויים שלא נשמרו. לעבור בכל זאת?')) setChId(Number(e.target.value)); }} aria-label="מצלמה">
          {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button onClick={load} disabled={!!busy}>תמונה חדשה</button>
        <div className="spacer" />
        <button onClick={testDetect} disabled={!!busy || !chId}>{busy === 'detect' ? 'מזהה…' : 'בדיקת זיהוי'}</button>
        <button className="primary" onClick={save} disabled={!!busy || !dirty}>{busy === 'save' ? 'שומר…' : 'שמירה'}</button>
      </div>
      {err && <div className="error">{err}</div>}
      {msg && <div className="notice">{msg}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 320px', gap: 16, marginTop: 10 }}>
        <div className="col">
          <div className="notice small">
            לחץ על התמונה כדי לסמן את פינות החניה (4 נקודות בדרך כלל), ואז "סיום חניה". את הנקודות אפשר לגרור כדי לתקן.
            סמן את <strong>רצפת החניה</strong> – האזור שבו נמצאים הגלגלים.
          </div>
          <div className="editor-wrap">
            {img && <img src={img} alt="תמונת המצלמה" draggable={false} onError={() => setErr('לא ניתן לקבל תמונה מהמצלמה')} />}
            <svg ref={svgRef} viewBox="0 0 1 1" preserveAspectRatio="none" onClick={onSvgClick}
              onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerLeave={endDrag} style={{ cursor: 'crosshair' }}>
              {det?.boxes.map((b, i) => (
                <rect key={i} x={b.x1} y={b.y1} width={b.x2 - b.x1} height={b.y2 - b.y1} fill="none" stroke="#ffd60a" strokeWidth="0.003" strokeDasharray="0.01 0.006" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 2 }} />
              ))}
              {spots.map((s) => {
                const o = overlapFor(s.id);
                const color = o ? (o.raw ? '#eb6263' : '#0aac23') : selected === s.id ? '#338ced' : '#efefef';
                return (
                  <g key={s.id} onClick={(e) => { e.stopPropagation(); setSelected(s.id); }}>
                    <polygon points={s.polygon.map((p) => p.join(',')).join(' ')} fill={color} fillOpacity="0.22" stroke={color} vectorEffect="non-scaling-stroke" style={{ strokeWidth: selected === s.id ? 3 : 2 }} />
                    {s.polygon.map((p, i) => (
                      <circle key={i} cx={p[0]} cy={p[1]} r="0.008" fill={color} stroke="#000" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 1, cursor: 'move' }}
                        onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.ownerSVGElement.setPointerCapture(e.pointerId); drag.current = { spotId: s.id, idx: i, moved: false }; }}
                        onClick={(e) => e.stopPropagation()} />
                    ))}
                  </g>
                );
              })}
              {draft.length > 0 && (
                <g pointerEvents="none">
                  <polyline points={draft.map((p) => p.join(',')).join(' ')} fill="#338ced" fillOpacity="0.15" stroke="#338ced" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 2 }} strokeDasharray="6 4" />
                  {draft.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r="0.007" fill="#338ced" />)}
                </g>
              )}
            </svg>
            {spots.map((s) => {
              const cx = s.polygon.reduce((a, p) => a + p[0], 0) / s.polygon.length;
              const cy = s.polygon.reduce((a, p) => a + p[1], 0) / s.polygon.length;
              return <span key={s.id} className="badge" style={{ position: 'absolute', left: `${cx * 100}%`, top: `${cy * 100}%`, transform: 'translate(-50%, -50%)', pointerEvents: 'none', background: '#000b' }}>{s.name}</span>;
            })}
          </div>
          <div className="row">
            <button className="primary" onClick={finishDraft} disabled={draft.length < 3}>סיום חניה ({draft.length} נקודות)</button>
            <button onClick={() => setDraft((d) => d.slice(0, -1))} disabled={!draft.length}>בטל נקודה אחרונה</button>
            <button onClick={() => setDraft([])} disabled={!draft.length}>נקה</button>
            {det && <span className="small muted">מסגרות צהובות = רכבים שזוהו ({det.boxes.length}). ירוק = פנויה, אדום = תפוסה.</span>}
          </div>
        </div>
        <aside className="card" style={{ alignSelf: 'start' }}>
          <h3>חניות ({spots.length})</h3>
          {!spots.length && <p className="muted small">עדיין לא סומנו חניות במצלמה הזו.</p>}
          <div className="col">
            {spots.map((s) => {
              const o = overlapFor(s.id);
              return (
                <div key={s.id} className="col" style={{ gap: 6, padding: 8, borderRadius: 8, background: selected === s.id ? 'var(--surface-3)' : 'var(--surface-2)' }} onClick={() => setSelected(s.id)}>
                  <div className="row">
                    <input value={s.name} onChange={(e) => updateSpot(s.id, { name: e.target.value })} style={{ flex: 1 }} aria-label="שם חניה" />
                    <button className="danger icon" onClick={() => removeSpot(s.id)} aria-label="מחיקה">🗑</button>
                  </div>
                  <div className="row small">
                    <label className="check"><input type="checkbox" checked={s.notify} onChange={(e) => updateSpot(s.id, { notify: e.target.checked })} /> התראה כשמתפנה</label>
                  </div>
                  <label className="row small muted">סף חפיפה
                    <input type="number" min="5" max="95" step="5" style={{ width: 110 }} placeholder="ברירת מחדל"
                      value={s.threshold == null ? '' : Math.round(s.threshold * 100)}
                      onChange={(e) => updateSpot(s.id, { threshold: e.target.value === '' ? null : Number(e.target.value) / 100 })} />%
                  </label>
                  {o && <span className="small">{o.raw ? '🔴 תפוסה' : '🟢 פנויה'} · חפיפה {Math.round((o.overlap || 0) * 100)}%</span>}
                </div>
              );
            })}
          </div>
          <p className="muted small" style={{ marginBottom: 0 }}>
            סף חפיפה: כמה מהחניה צריך להיות מכוסה ברכב כדי שתיחשב תפוסה. אם חניה פנויה מזוהה כתפוסה (רכב שכן "גולש" אליה) – העלה את הסף.
          </p>
        </aside>
      </div>
    </div>
  );
}
