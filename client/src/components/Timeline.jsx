import React, { useMemo, useRef, useState } from 'react';
import { EVENT_LABELS, fmtTime, pad2 } from '../api.js';

const EVENT_COLORS = { motion: '#d28e05', people: '#e24d8b', vehicle: '#00a888', animal: '#9887ef', parking_free: '#0aac23', parking_taken: '#eb6263' };

/**
 * ציר זמן יומי: קטעי הקלטה, סימוני אירועים, וסמן המיקום הנוכחי. ניתן לזום (24/6/1 שעות).
 */
export default function Timeline({ dayStart, files, events, cursor, onSeek }) {
  const [span, setSpan] = useState(24); // שעות
  const [center, setCenter] = useState(null);
  const [hover, setHover] = useState(null);
  const ref = useRef(null);

  const DAY = 86400000;
  const spanMs = span * 3600000;
  const c = center ?? cursor ?? dayStart + DAY / 2;
  const viewStart = span === 24 ? dayStart : Math.min(Math.max(dayStart, c - spanMs / 2), dayStart + DAY - spanMs);
  const viewEnd = viewStart + spanMs;
  const pct = (t) => ((t - viewStart) / spanMs) * 100;

  const ticks = useMemo(() => {
    const step = span === 24 ? 2 : span === 6 ? 0.5 : 1 / 12; // שעות
    const out = [];
    for (let h = Math.ceil((viewStart - dayStart) / 3600000 / step) * step; dayStart + h * 3600000 < viewEnd; h += step) {
      const t = dayStart + h * 3600000;
      const d = new Date(t);
      out.push({ t, label: `${pad2(d.getHours())}:${pad2(d.getMinutes())}` });
    }
    return out;
  }, [span, viewStart, viewEnd, dayStart]);

  const tsFromEvent = (e) => {
    const r = ref.current.getBoundingClientRect();
    return viewStart + ((e.clientX - r.left) / r.width) * spanMs;
  };

  const inView = (s, e) => e > viewStart && s < viewEnd;

  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="row">
        <span className="muted small">זום:</span>
        <div className="seg">
          {[24, 6, 1].map((h) => (
            <button key={h} className={span === h ? 'on' : ''} onClick={() => { setSpan(h); setCenter(cursor ?? null); }}>{h === 24 ? 'יום' : `${h} שע׳`}</button>
          ))}
        </div>
        {span !== 24 && (
          <>
            {/* הזזה בחצי טווח: המרכז החדש הוא קצה התצוגה הנוכחית */}
            <button className="icon" onClick={() => setCenter(viewStart)} aria-label="מוקדם יותר">→ מוקדם</button>
            <button className="icon" onClick={() => setCenter(viewEnd)} aria-label="מאוחר יותר">מאוחר ←</button>
          </>
        )}
        <div className="spacer" />
        <span className="small muted">
          <span className="status-dot" style={{ background: 'var(--series-1)' }} /> הקלטה&nbsp;&nbsp;
          {Object.entries(EVENT_COLORS).slice(0, 4).map(([k, col]) => (
            <span key={k} style={{ marginInlineStart: 10 }}><span className="status-dot" style={{ background: col }} /> {EVENT_LABELS[k]}</span>
          ))}
        </span>
      </div>
      <div
        ref={ref}
        className="timeline"
        role="slider"
        aria-label="ציר זמן"
        aria-valuetext={cursor ? fmtTime(cursor, true) : 'לא נבחר'}
        tabIndex={0}
        onClick={(e) => onSeek(tsFromEvent(e))}
        onMouseMove={(e) => setHover(tsFromEvent(e))}
        onMouseLeave={() => setHover(null)}
        onKeyDown={(e) => {
          if (!cursor) return;
          if (e.key === 'ArrowRight') onSeek(cursor + 30000);
          if (e.key === 'ArrowLeft') onSeek(cursor - 30000);
        }}
      >
        <div className="ticks">
          {ticks.map((t) => <div key={t.t} className="tick" style={{ left: `${pct(t.t)}%` }}>{t.label}</div>)}
        </div>
        {files.filter((f) => inView(f.start, f.end)).map((f) => (
          <div key={f.start} className="seg-rec" style={{ left: `${Math.max(0, pct(f.start))}%`, width: `${Math.min(100, pct(f.end)) - Math.max(0, pct(f.start))}%` }} />
        ))}
        {events.filter((e) => inView(e.ts, e.ts + 1)).map((e) => (
          <div key={e.id} className="ev" title={`${EVENT_LABELS[e.type] || e.type} ${fmtTime(e.ts, true)}`}
            style={{ left: `${pct(e.ts)}%`, background: EVENT_COLORS[e.type] || '#9c9c9c' }} />
        ))}
        {cursor && cursor >= viewStart && cursor <= viewEnd && <div className="cursor" style={{ left: `${pct(cursor)}%` }} />}
        {hover && (
          <>
            <div className="hover" style={{ left: `${pct(hover)}%` }} />
            <div className="tip" style={{ left: `${Math.min(96, Math.max(4, pct(hover)))}%` }}>{fmtTime(hover, true)}</div>
          </>
        )}
      </div>
    </div>
  );
}
