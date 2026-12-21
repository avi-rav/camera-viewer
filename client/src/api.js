/** קריאה ל-API של השרת. זורק Error עם הודעה בעברית. */
export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) data = await res.json();
  if (res.status === 401 && !path.startsWith('/auth')) window.dispatchEvent(new Event('auth-lost'));
  if (!res.ok) throw new Error(data?.error || `שגיאה ${res.status}`);
  return data;
}

export const pad2 = (n) => String(n).padStart(2, '0');

export function fmtTime(ts, withSec = false) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}${withSec ? `:${pad2(d.getSeconds())}` : ''}`;
}

export function fmtDate(ts) {
  const d = new Date(ts);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export const fmtDateTime = (ts) => `${fmtDate(ts)} ${fmtTime(ts, true)}`;

export function isoDay(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function dayStartOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

export const EVENT_LABELS = {
  motion: 'תנועה', people: 'אדם', vehicle: 'רכב', animal: 'בעל חיים', face: 'פנים', package: 'חבילה',
  parking_free: 'חניה התפנתה', parking_taken: 'חניה נתפסה', offline: 'ניתוק', online: 'חיבור חוזר',
};

export function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'עכשיו';
  if (s < 3600) return `לפני ${Math.round(s / 60)} דק׳`;
  if (s < 86400) return `לפני ${Math.round(s / 3600)} שע׳`;
  return fmtDate(ts);
}
