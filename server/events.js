import fs from 'node:fs';
import path from 'node:path';
import { db, getSetting } from './db.js';
import { SNAP_DIR } from './config.js';
import { getDevice, reolinkFor, onvifFor, streamName } from './devices.js';
import { frameJpeg } from './go2rtc.js';
import { notify, broadcast } from './notify.js';

export const EVENT_LABELS = {
  motion: 'תנועה', people: 'אדם', vehicle: 'רכב', animal: 'בעל חיים', face: 'פנים', package: 'חבילה',
  parking_free: 'חניה התפנתה', parking_taken: 'חניה נתפסה', offline: 'ניתוק', online: 'חיבור חוזר',
};

const active = new Map(); // `${channelId}:${type}` → eventId
const lastNotified = new Map(); // channelId → ts
let pollTimer = null;
const onvifListening = new Set();

/** שמירת צילום לאירוע. מחזיר שם קובץ או null. */
export async function saveSnapshot(channelId, buffer) {
  try {
    if (!buffer) {
      const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
      const device = getDevice(ch.device_id);
      buffer = device.type === 'reolink'
        ? await reolinkFor(device).snapshot(ch.idx, 'main').catch(() => frameJpeg(streamName(channelId, 'sub')))
        : await frameJpeg(streamName(channelId, 'sub'));
    }
    const day = new Date().toISOString().slice(0, 10);
    fs.mkdirSync(path.join(SNAP_DIR, day), { recursive: true });
    const file = `${day}/${channelId}_${Date.now()}.jpg`;
    fs.writeFileSync(path.join(SNAP_DIR, file), buffer);
    return { file, buffer };
  } catch (e) {
    console.error(`snapshot ch${channelId}:`, e.message);
    return { file: null, buffer: null };
  }
}

export function insertEvent({ channelId = null, deviceId = null, type, ts = Date.now(), endTs = null, snapshot = null, details = null }) {
  const r = db.prepare('INSERT INTO events(channel_id, device_id, type, ts, end_ts, snapshot, details) VALUES (?,?,?,?,?,?,?)')
    .run(channelId, deviceId, type, ts, endTs, snapshot, details ? JSON.stringify(details) : null);
  return Number(r.lastInsertRowid);
}

/** מעבד שינוי מצב זיהוי בערוץ (התחלה/סיום). */
async function handleState(ch, type, isOn) {
  const key = `${ch.id}:${type}`;
  const settings = getSetting('motion');
  if (isOn && !active.has(key)) {
    const id = insertEvent({ channelId: ch.id, deviceId: ch.device_id, type });
    active.set(key, id);
    const now = Date.now();
    // אדם/רכב עדיפים על "תנועה" כללית; התראה אחת לכל פרק זמן
    if (ch.motion_alerts && settings.types.includes(type) && now - (lastNotified.get(ch.id) || 0) > settings.cooldownSec * 1000) {
      lastNotified.set(ch.id, now);
      const snap = await saveSnapshot(ch.id);
      if (snap.file) db.prepare('UPDATE events SET snapshot = ? WHERE id = ?').run(snap.file, id);
      await notify('motion', { channelId: ch.id, eventId: id, type, ts: now },
        `${EVENT_LABELS[type] || type} – ${ch.name}`, snap.buffer);
    } else {
      broadcast('event', { channelId: ch.id, eventId: id, type, ts: now });
    }
  } else if (!isOn && active.has(key)) {
    db.prepare('UPDATE events SET end_ts = ? WHERE id = ?').run(Date.now(), active.get(key));
    active.delete(key);
  }
}

async function pollReolink() {
  const devices = db.prepare("SELECT * FROM devices WHERE enabled = 1 AND type = 'reolink'").all();
  for (const device of devices) {
    const chans = db.prepare('SELECT * FROM channels WHERE device_id = ? AND enabled = 1').all(device.id);
    if (!chans.length) continue;
    try {
      const states = await reolinkFor(device).detectionStates(chans.map((c) => c.idx));
      for (const ch of chans) {
        const s = states[ch.idx] || {};
        for (const [type, on] of Object.entries(s)) await handleState(ch, type, on);
      }
    } catch {
      // שגיאות חיבור מדווחות במודול הבריאות
    }
  }
}

async function ensureOnvifListeners() {
  const devices = db.prepare("SELECT * FROM devices WHERE enabled = 1 AND type = 'onvif'").all();
  for (const device of devices) {
    if (onvifListening.has(device.id)) continue;
    onvifListening.add(device.id);
    const chans = db.prepare('SELECT * FROM channels WHERE device_id = ? AND enabled = 1').all(device.id);
    try {
      await onvifFor(device).listenMotion((source, on) => {
        // אם יש כמה ערוצים ואין זיהוי מקור – משייך לערוץ הראשון
        const ch = chans.find((c) => source && (c.onvif_main === source || c.name === source)) || chans[0];
        if (ch) handleState(ch, 'motion', on);
      }, () => onvifListening.delete(device.id));
    } catch {
      onvifListening.delete(device.id);
    }
  }
}

export function resetDeviceListeners(deviceId) {
  onvifListening.delete(deviceId);
}

export function startEvents() {
  const loop = async () => {
    try {
      await pollReolink();
      await ensureOnvifListeners();
    } catch (e) {
      console.error('events loop:', e.message);
    }
    pollTimer = setTimeout(loop, Math.max(1, getSetting('motion').pollSec) * 1000);
  };
  loop();
  // ניקוי אירועים ישנים פעם ביום
  setInterval(cleanupOld, 6 * 3600 * 1000).unref();
  cleanupOld();
}

export function stopEvents() {
  clearTimeout(pollTimer);
}

function cleanupOld() {
  const days = getSetting('retention').eventsDays || 30;
  const cutoff = Date.now() - days * 86400000;
  const old = db.prepare('SELECT snapshot FROM events WHERE ts < ? AND snapshot IS NOT NULL').all(cutoff);
  for (const { snapshot } of old) fs.rm(path.join(SNAP_DIR, snapshot), { force: true }, () => {});
  db.prepare('DELETE FROM events WHERE ts < ?').run(cutoff);
  db.prepare('DELETE FROM parking_log WHERE ts < ?').run(cutoff);
  // מחיקת תיקיות ימים ריקות
  for (const dir of fs.readdirSync(SNAP_DIR)) {
    const p = path.join(SNAP_DIR, dir);
    try { if (fs.statSync(p).isDirectory() && !fs.readdirSync(p).length) fs.rmdirSync(p); } catch { /* ignore */ }
  }
}
