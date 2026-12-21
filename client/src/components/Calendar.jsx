import React, { useEffect, useState } from 'react';
import { api, isoDay, pad2 } from '../api.js';

const DOW = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

/** לוח חודשי שמסמן ימים עם הקלטות. */
export default function Calendar({ channelId, value, onChange }) {
  const [y0, m0] = value.split('-').map(Number);
  const [ym, setYm] = useState({ y: y0, m: m0 });
  const [days, setDays] = useState(new Set());
  const [loading, setLoading] = useState(false);

  useEffect(() => { setYm({ y: y0, m: m0 }); }, [y0, m0]);
  useEffect(() => {
    if (!channelId) return;
    setLoading(true);
    api(`/playback/${channelId}/days?year=${ym.y}&month=${ym.m}`)
      .then((r) => setDays(new Set(r.days)))
      .catch(() => setDays(new Set()))
      .finally(() => setLoading(false));
  }, [channelId, ym.y, ym.m]);

  const first = new Date(ym.y, ym.m - 1, 1).getDay();
  const count = new Date(ym.y, ym.m, 0).getDate();
  const today = isoDay();
  const move = (d) => setYm(({ y, m }) => {
    const n = new Date(y, m - 1 + d, 1);
    return { y: n.getFullYear(), m: n.getMonth() + 1 };
  });

  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <button className="icon" onClick={() => move(-1)} aria-label="חודש קודם">→</button>
        <strong>{MONTHS[ym.m - 1]} {ym.y}</strong>
        <button className="icon" onClick={() => move(1)} aria-label="חודש הבא">←</button>
      </div>
      <div className="cal" style={{ opacity: loading ? 0.6 : 1 }}>
        {DOW.map((d) => <div key={d} className="dow">{d}</div>)}
        {Array.from({ length: first }, (_, i) => <span key={`b${i}`} />)}
        {Array.from({ length: count }, (_, i) => {
          const d = i + 1;
          const iso = `${ym.y}-${pad2(ym.m)}-${pad2(d)}`;
          const cls = [days.has(d) ? 'has' : '', iso === value ? 'sel' : '', iso === today ? 'today' : ''].join(' ');
          return (
            <button key={d} className={cls} onClick={() => onChange(iso)} title={days.has(d) ? 'יש הקלטות' : 'אין הקלטות'}>{d}</button>
          );
        })}
      </div>
      <span className="small muted">ימים עם מסגרת כחולה – יש הקלטות</span>
    </div>
  );
}
