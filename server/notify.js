import { getSetting } from './db.js';
import { decrypt } from './crypto.js';
import { allowedChannelIds } from './auth.js';
import { inQuietHours } from './util.js';

// ---------- SSE: התראות בזמן אמת לדפדפן ----------
const clients = new Set(); // { res, user }

export function sseHandler(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');
  const client = { res, user: req.user, allowed: allowedChannelIds(req.user), refreshed: Date.now() };
  clients.add(client);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(client); });
}

/**
 * שולח אירוע לכל הדפדפנים המחוברים שמורשים לערוץ.
 * @param {string} type  motion | parking | health | parking-state
 * @param {object} data  חייב לכלול channelId (או null לאירוע כללי למנהלים)
 */
export function broadcast(type, data) {
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) {
    if (Date.now() - c.refreshed > 60000) { c.allowed = allowedChannelIds(c.user); c.refreshed = Date.now(); }
    const ok = data.channelId == null ? c.user.role === 'admin' : c.allowed.has(data.channelId);
    if (ok) c.res.write(payload);
  }
}

// ---------- טלגרם ----------

export async function sendTelegram(text, photo, { force = false, override } = {}) {
  const tg = override || getSetting('telegram');
  if (!force && !tg.enabled) return false;
  const token = override?.botToken || decrypt(tg.botTokenEnc);
  if (!token || !tg.chatId) throw new Error('לא הוגדרו טוקן בוט ו-Chat ID');
  const base = `https://api.telegram.org/bot${token}`;
  let r;
  if (photo) {
    const form = new FormData();
    form.append('chat_id', tg.chatId);
    form.append('caption', text);
    form.append('photo', new Blob([photo], { type: 'image/jpeg' }), 'snapshot.jpg');
    r = await fetch(`${base}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
  } else {
    r = await fetch(`${base}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: tg.chatId, text }), signal: AbortSignal.timeout(20000),
    });
  }
  const data = await r.json().catch(() => ({}));
  if (!data.ok) throw new Error(`טלגרם: ${data.description || r.status}`);
  return true;
}

/** התראה מלאה: דפדפן תמיד, טלגרם רק מחוץ לשעות השקטות. */
export async function notify(type, data, text, photo) {
  broadcast(type, { ...data, text });
  if (inQuietHours(getSetting('quietHours'))) return;
  try {
    await sendTelegram(text, photo);
  } catch (e) {
    console.error('telegram:', e.message);
  }
}
