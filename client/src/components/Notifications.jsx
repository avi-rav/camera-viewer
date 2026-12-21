import React, { useEffect, useRef, useState } from 'react';
import { EVENT_LABELS, fmtTime } from '../api.js';

/**
 * מאזין לאירועים בזמן אמת מהשרת (SSE): מציג הודעות קופצות,
 * ושולח התראת דפדפן כשהלשונית ברקע. מפיץ גם window event 'cv-sse' לרכיבים אחרים.
 */
export default function Notifications() {
  const [toasts, setToasts] = useState([]);
  const [perm, setPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'denied');
  const idRef = useRef(0);

  useEffect(() => {
    const es = new EventSource('/api/events/stream');
    const push = (kind, text) => {
      const id = ++idRef.current;
      setToasts((t) => [...t.slice(-4), { id, kind, text, ts: Date.now() }]);
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 9000);
      if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try { new Notification('מצלמות', { body: text, tag: `${kind}-${id}` }); } catch { /* ignore */ }
      }
    };
    const handler = (kind) => (e) => {
      const data = JSON.parse(e.data);
      window.dispatchEvent(new CustomEvent('cv-sse', { detail: { kind, data } }));
      if (kind === 'parking' || kind === 'motion' || kind === 'health') push(kind, data.text || EVENT_LABELS[data.type] || kind);
    };
    for (const k of ['parking', 'motion', 'health', 'event', 'parking-state']) es.addEventListener(k, handler(k));
    return () => es.close();
  }, []);

  return (
    <div className="toasts" aria-live="polite">
      {perm === 'default' && (
        <div className="toast">
          <div className="col">
            <span>להציג התראות גם כשהלשונית ברקע?</span>
            <div className="row">
              <button className="primary" onClick={() => Notification.requestPermission().then(setPerm)}>אפשר התראות</button>
              <button className="ghost" onClick={() => setPerm('dismissed')}>לא עכשיו</button>
            </div>
          </div>
        </div>
      )}
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span className="muted small">{fmtTime(t.ts)}</span>
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

/** הוק לקבלת אירועי SSE ברכיבים. */
export function useSse(kind, cb) {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    const h = (e) => { if (e.detail.kind === kind) ref.current(e.detail.data); };
    window.addEventListener('cv-sse', h);
    return () => window.removeEventListener('cv-sse', h);
  }, [kind]);
}
