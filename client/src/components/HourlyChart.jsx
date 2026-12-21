import React, { useState } from 'react';

/**
 * גרף עמודות: ממוצע חניות פנויות לכל שעה ביום. סדרה אחת (ללא מקרא),
 * קו ייחוס מקווקו לסך החניות, tooltip בריחוף/מקלדת, ותצוגת טבלה.
 */
export default function HourlyChart({ hourly, total }) {
  const [hover, setHover] = useState(null);
  const [asTable, setAsTable] = useState(false);
  const W = 720;
  const H = 220;
  const M = { top: 16, right: 64, bottom: 26, left: 30 };
  const iw = W - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const max = Math.max(1, total || 0, ...hourly.map((h) => h.avgFree || 0));
  const yTicks = niceTicks(max);
  const yMax = yTicks[yTicks.length - 1];
  const band = iw / 24;
  const bw = Math.min(24, band * 0.7);
  const y = (v) => M.top + ih - (v / yMax) * ih;
  const hasData = hourly.some((h) => h.avgFree != null);

  return (
    <div className="viz-root">
      <div className="row" style={{ marginBottom: 6 }}>
        <span className="small muted">ממוצע חניות פנויות לפי שעה</span>
        <div className="spacer" />
        <button className="ghost small" onClick={() => setAsTable(!asTable)}>{asTable ? 'הצג כגרף' : 'הצג כטבלה'}</button>
      </div>
      {!hasData && <p className="muted small">אין עדיין נתונים ליום זה.</p>}
      {hasData && asTable && (
        <table className="table">
          <thead><tr><th>שעה</th><th>ממוצע פנויות</th><th>מתוך</th></tr></thead>
          <tbody>
            {hourly.map((h) => <tr key={h.hour}><td className="ltr" style={{ textAlign: 'start' }}>{String(h.hour).padStart(2, '0')}:00</td><td>{h.avgFree ?? '—'}</td><td>{total}</td></tr>)}
          </tbody>
        </table>
      )}
      {hasData && !asTable && (
        <div style={{ position: 'relative', direction: 'ltr' }}>
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="גרף חניות פנויות לפי שעה" style={{ display: 'block' }}>
            {yTicks.map((t) => (
              <g key={t}>
                <line x1={M.left} x2={M.left + iw} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth="1" />
                <text x={M.left - 6} y={y(t)} fill="var(--text-secondary)" fontSize="11" textAnchor="end" dominantBaseline="middle">{t}</text>
              </g>
            ))}
            {hourly.map((h) => {
              if (h.avgFree == null) return null;
              const x = M.left + h.hour * band + (band - bw) / 2;
              const top = y(h.avgFree);
              const height = M.top + ih - top;
              const r = Math.min(4, height);
              // עמודה עם קצה מעוגל (4px) למעלה ובסיס ישר
              const d = height <= 0 ? '' : `M${x},${M.top + ih} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${M.top + ih} Z`;
              return <path key={h.hour} d={d} fill="var(--series-1)" opacity={hover && hover.hour !== h.hour ? 0.55 : 1} />;
            })}
            {total > 0 && (
              <g>
                <line x1={M.left} x2={M.left + iw} y1={y(total)} y2={y(total)} stroke="var(--text-secondary)" strokeWidth="1.5" strokeDasharray="6 4" />
                <text x={M.left + iw + 6} y={y(total)} fill="var(--text-secondary)" fontSize="11" dominantBaseline="middle">סה״כ {total}</text>
              </g>
            )}
            {hourly.map((h) => (h.hour % 3 === 0 ? (
              <text key={h.hour} x={M.left + h.hour * band + band / 2} y={H - 8} fill="var(--text-secondary)" fontSize="11" textAnchor="middle">{String(h.hour).padStart(2, '0')}:00</text>
            ) : null))}
            {/* אזורי ריחוף רחבים מהעמודה */}
            {hourly.map((h) => (
              <rect key={h.hour} x={M.left + h.hour * band} y={M.top} width={band} height={ih} fill="transparent"
                tabIndex={h.avgFree != null ? 0 : -1}
                aria-label={`${h.hour}:00 – ${h.avgFree ?? 'אין נתונים'} פנויות`}
                onMouseEnter={() => setHover(h)} onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(h)} onBlur={() => setHover(null)} />
            ))}
          </svg>
          {hover && hover.avgFree != null && (
            <div className="viz-tip" style={{ left: `${((M.left + hover.hour * band + band / 2) / W) * 100}%`, top: `${(y(hover.avgFree) / H) * 100}%` }}>
              {String(hover.hour).padStart(2, '0')}:00 · <strong>{hover.avgFree}</strong> פנויות בממוצע
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function niceTicks(max) {
  const step = max <= 5 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : 10;
  const out = [];
  for (let v = 0; v <= max + step - 0.001; v += step) out.push(v);
  return out;
}
