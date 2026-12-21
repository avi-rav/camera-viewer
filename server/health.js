import { db } from './db.js';
import { checkPort } from './util.js';
import { reolinkFor, onvifFor, streamName } from './devices.js';
import { streamsStatus, isRunning } from './go2rtc.js';
import { notify } from './notify.js';
import { insertEvent } from './events.js';
import { neolinkStatus, cameraState } from './neolink.js';

let status = { checkedAt: 0, go2rtc: false, devices: [] };
const prevOnline = new Map();
const INTERVAL = 60000;

/** בדיקת נגישות: אילו פורטים פתוחים, עם הסבר מה חסר. */
export async function reachability(host, ports) {
  const results = await Promise.all(ports.map(async ({ port, label }) => ({ port, label, open: await checkPort(host, port) })));
  const hints = [];
  if (results.every((r) => !r.open)) {
    hints.push('לא ניתן להגיע לכתובת בכלל. אם ה-NVR באתר אחר – ודא ש-Tailscale (או ה-VPN) מחובר ושהרשת של האתר מנותבת (subnet route מאושר).');
  } else {
    for (const r of results) {
      if (r.open) continue;
      if (r.label === 'RTSP') hints.push('פורט RTSP סגור: הפעל RTSP בהגדרות ה-NVR (רשת → מתקדם → הגדרות שרת).');
      else if (r.label.startsWith('HTTP')) hints.push(`פורט ${r.label} סגור: הפעל HTTP/HTTPS בהגדרות ה-NVR (בקושחות חדשות הוא כבוי כברירת מחדל).`);
      else if (r.label === 'ONVIF') hints.push('פורט ONVIF סגור: הפעל ONVIF בהגדרות ה-NVR (נדרש רק לגילוי ברשת ולמצלמות שאינן Reolink).');
    }
  }
  return { host, results, hints };
}

async function checkDevice(d, streams) {
  const out = { id: d.id, name: d.name, type: d.type, host: d.host, online: false, error: null, hdd: null, channels: [] };
  const chans = db.prepare('SELECT * FROM channels WHERE device_id = ? AND enabled = 1 ORDER BY sort, idx').all(d.id);
  try {
    if (d.type === 'reolink') {
      const client = reolinkFor(d);
      const { info, channels } = await client.channels();
      out.online = true;
      out.model = info.model;
      out.firmware = info.firmVer;
      out.hdd = await client.hdd().catch(() => null);
      const byIdx = new Map(channels.map((c) => [c.idx, c]));
      out.channels = chans.map((c) => ({ id: c.id, name: c.name, cameraOnline: byIdx.get(c.idx)?.online ?? null }));
    } else if (d.type === 'reolink_uid') {
      const st = neolinkStatus();
      const states = chans.map((c) => cameraState(d.id, c.idx));
      out.host = `UID ${d.uid}`;
      out.model = states.find((s) => s?.model)?.model;
      out.firmware = states.find((s) => s?.firmware)?.firmware;
      out.channels = chans.map((c, i) => ({ id: c.id, name: c.name, cameraOnline: states[i] ? states[i].connected : null }));
      if (!st.ok) { out.online = false; out.error = st.missing.join(' · '); }
      else if (st.fatal) { out.online = false; out.error = st.fatal; }
      else if (!st.running) { out.online = false; out.error = 'Neolink לא רץ (ראה פרטים בדף זה)'; }
      else if (states.some((s) => s?.connected)) out.online = true;
      else {
        // עדיין מתחבר דרך שרתי Reolink – לא מדווחים ניתוק כדי לא ליצור התראות שווא
        out.online = null;
        out.error = states.find((s) => s?.error)?.error || (st.lastError ? `מתחבר… (${st.lastError.msg})` : 'מתחבר דרך שרתי Reolink…');
      }
    } else if (d.type === 'onvif') {
      await onvifFor(d).get();
      out.online = true;
      out.channels = chans.map((c) => ({ id: c.id, name: c.name, cameraOnline: null }));
    } else {
      out.channels = chans.map((c) => ({ id: c.id, name: c.name, cameraOnline: null }));
      out.online = null; // RTSP ידני – נקבע לפי מצב הזרם
    }
  } catch (e) {
    out.error = e.message;
  }
  for (const c of out.channels) {
    const s = streams?.[streamName(c.id, 'sub')] || streams?.[streamName(c.id, 'main')];
    c.streamActive = s ? s.active : null;
    c.viewers = (streams?.[streamName(c.id, 'sub')]?.consumers || 0) + (streams?.[streamName(c.id, 'main')]?.consumers || 0);
  }
  return out;
}

export async function runHealthCheck() {
  const streams = await streamsStatus();
  const devices = db.prepare('SELECT * FROM devices WHERE enabled = 1').all();
  const results = await Promise.all(devices.map((d) => checkDevice(d, streams)));
  for (const r of results) {
    if (r.online === null) continue;
    const prev = prevOnline.get(r.id);
    prevOnline.set(r.id, r.online);
    if (prev === undefined || prev === r.online) continue;
    insertEvent({ deviceId: r.id, type: r.online ? 'online' : 'offline', details: r.error ? { error: r.error } : null });
    notify('health', { channelId: null, deviceId: r.id, online: r.online },
      r.online ? `✅ ${r.name}: החיבור חזר` : `⚠️ ${r.name}: אין חיבור (${r.error || 'לא זמין'})`);
  }
  for (const r of results) {
    for (const h of r.hdd || []) {
      if (h.usedPercent == null) continue;
      if (!h.mounted) r.warning = 'הדיסק ב-NVR אינו מחובר – אין הקלטה!';
    }
  }
  const neo = neolinkStatus();
  status = { checkedAt: Date.now(), go2rtc: isRunning(), neolink: devices.some((d) => d.type === 'reolink_uid') ? neo : null, devices: results };
  return status;
}

export const getHealth = () => status;

export function startHealth() {
  const loop = () => runHealthCheck().catch((e) => console.error('health:', e.message));
  setTimeout(loop, 5000);
  setInterval(loop, INTERVAL).unref();
}
