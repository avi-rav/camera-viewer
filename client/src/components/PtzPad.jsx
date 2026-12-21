import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

/** לוח שליטה ב-PTZ: לחיצה ממושכת מזיזה, שחרור עוצר. */
export default function PtzPad({ channelId }) {
  const [speed, setSpeed] = useState(25);
  const [err, setErr] = useState('');
  const [presets, setPresets] = useState([]);

  useEffect(() => {
    api(`/ptz/${channelId}/presets`).then((r) => setPresets(r.presets)).catch(() => {});
  }, [channelId]);

  const send = (op, extra = {}) => api(`/ptz/${channelId}`, { method: 'POST', body: { op, speed, ...extra } })
    .then(() => setErr('')).catch((e) => setErr(e.message));

  const btn = (op, label, aria) => (
    <button
      aria-label={aria}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); send(op); }}
      onPointerUp={() => send('Stop')}
      onPointerCancel={() => send('Stop')}
    >{label}</button>
  );

  return (
    <div className="col">
      <h3>שליטת מצלמה</h3>
      <div className="ptz">
        {btn('ZoomDec', '−', 'זום החוצה')}{btn('Up', '▲', 'למעלה')}{btn('ZoomInc', '+', 'זום פנימה')}
        {/* בפריסה מימין לשמאל הפריט הראשון מוצג בצד ימין */}
        {btn('Right', '▶', 'ימינה')}<button onClick={() => send('Stop')} aria-label="עצור">■</button>{btn('Left', '◀', 'שמאלה')}
        <span />{btn('Down', '▼', 'למטה')}<span />
      </div>
      <label className="field">מהירות: {speed}
        <input type="range" min="1" max="64" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
      </label>
      {presets.length > 0 && (
        <label className="field">נקודות שמורות
          <select onChange={(e) => e.target.value !== '' && send('ToPos', { preset: e.target.value })} defaultValue="">
            <option value="">בחר…</option>
            {presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      {err && <div className="error small">{err}</div>}
    </div>
  );
}
