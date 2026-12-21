import { db } from './db.js';
import { decrypt } from './crypto.js';
import { ReolinkClient } from './adapters/reolink.js';
import { OnvifDevice } from './adapters/generic.js';
import { HttpError } from './util.js';
import { neolinkUrl } from './neolink.js';

const clients = new Map(); // deviceId → { reolink?, onvif? }

export function getDevice(id) {
  const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(id);
  if (!d) throw new HttpError(404, 'המכשיר לא נמצא');
  return d;
}

export function getChannel(id) {
  const c = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
  if (!c) throw new HttpError(404, 'הערוץ לא נמצא');
  return c;
}

/** הגדרות חיבור (עם סיסמה מפוענחת) – לשימוש פנימי בשרת בלבד. */
export function deviceConfig(d) {
  return {
    host: d.host,
    port: d.type === 'onvif' ? (d.onvif_port || d.http_port || 80) : d.http_port,
    https: !!d.https,
    rtspPort: d.rtsp_port || 554,
    username: d.username,
    password: decrypt(d.password_enc),
  };
}

export function reolinkFor(device) {
  const entry = clients.get(device.id) || {};
  if (!entry.reolink) {
    entry.reolink = new ReolinkClient(deviceConfig(device));
    clients.set(device.id, entry);
  }
  return entry.reolink;
}

export function onvifFor(device) {
  const entry = clients.get(device.id) || {};
  if (!entry.onvif) {
    entry.onvif = new OnvifDevice({ ...deviceConfig(device), port: device.onvif_port || device.http_port || 80 });
    clients.set(device.id, entry);
  }
  return entry.onvif;
}

/** סוגר חיבורים שמורים למכשיר (אחרי עדכון/מחיקה). */
export async function invalidateDevice(id) {
  const entry = clients.get(id);
  clients.delete(id);
  if (entry?.reolink) await entry.reolink.logout().catch(() => {});
  if (entry?.onvif) await entry.onvif.close().catch(() => {});
}

export async function closeAll() {
  await Promise.all([...clients.keys()].map(invalidateDevice));
}

/** כתובות המקור (main/sub) של ערוץ, כפי ש-go2rtc יקבל אותן. */
export function channelSources(ch, device) {
  if (device.type === 'reolink') {
    const c = reolinkFor(device);
    return { main: c.liveUrl(ch.idx, 'main', device.live_protocol), sub: c.liveUrl(ch.idx, 'sub', device.live_protocol) };
  }
  if (device.type === 'reolink_uid') {
    return { main: neolinkUrl(device.id, ch.idx, 'main'), sub: neolinkUrl(device.id, ch.idx, 'sub') };
  }
  const main = decrypt(ch.main_url_enc);
  return { main, sub: decrypt(ch.sub_url_enc) || main };
}

export const streamName = (channelId, quality) => `c${channelId}_${quality === 'main' ? 'main' : 'sub'}`;

export function parseStreamName(name) {
  const m = /^c(\d+)_(main|sub)$/.exec(String(name));
  return m ? { channelId: Number(m[1]), quality: m[2] } : null;
}

/** כל הזרמים שצריכים להיות מוגדרים ב-go2rtc. */
export function desiredStreams() {
  const rows = db.prepare(`SELECT c.*, d.id AS d_id FROM channels c JOIN devices d ON d.id = c.device_id
    WHERE c.enabled = 1 AND d.enabled = 1`).all();
  const out = {};
  for (const ch of rows) {
    try {
      const device = getDevice(ch.device_id);
      const { main, sub } = channelSources(ch, device);
      if (main) out[streamName(ch.id, 'main')] = main;
      if (sub) out[streamName(ch.id, 'sub')] = sub;
    } catch (e) {
      console.error(`stream config for channel ${ch.id}:`, e.message);
    }
  }
  return out;
}

/** ערוץ + מכשיר, עם בדיקה שהערוץ שייך למכשיר פעיל. */
export function channelWithDevice(channelId) {
  const ch = getChannel(channelId);
  const device = getDevice(ch.device_id);
  return { ch, device };
}
