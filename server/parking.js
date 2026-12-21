import sharp from 'sharp';
import { db, getSetting } from './db.js';
import { getDevice, reolinkFor, streamName } from './devices.js';
import { frameJpeg } from './go2rtc.js';
import { detectVehicles, modelAvailable } from './detector.js';
import { bestOverlap, StableState } from './geometry.js';
import { notify, broadcast } from './notify.js';
import { saveSnapshot, insertEvent } from './events.js';
import { inQuietHours } from './util.js';

/** מצב לכל ערוץ: התמונה האחרונה, הזיהויים, ומצב כל חניה. */
const live = new Map(); // channelId → { ts, jpeg, width, height, boxes, spots: Map(spotId → {...}) , error }
const stable = new Map(); // spotId → StableState
const lastAlert = new Map(); // spotId → ts
let timer = null;
let running = false;

export function spotsForChannel(channelId) {
  return db.prepare('SELECT * FROM parking_spots WHERE channel_id = ? ORDER BY sort, id').all(channelId)
    .map((s) => ({ ...s, polygon: JSON.parse(s.polygon), notify: !!s.notify }));
}

function channelsWithSpots() {
  return db.prepare(`SELECT DISTINCT c.* FROM channels c JOIN parking_spots p ON p.channel_id = c.id
    JOIN devices d ON d.id = c.device_id WHERE c.enabled = 1 AND d.enabled = 1`).all();
}

async function grab(ch) {
  const device = getDevice(ch.device_id);
  if (device.type === 'reolink') {
    // צילום ישיר מה-NVR (זול יותר מפענוח וידאו); אם נכשל – מהזרם
    try { return await reolinkFor(device).snapshot(ch.idx, 'sub'); } catch { /* fallback */ }
  }
  return frameJpeg(streamName(ch.id, 'sub'));
}

/** סיכום חניות לערוץ: { total, free, occupied, unknown } */
export function summary(channelId) {
  const spots = spotsForChannel(channelId);
  let free = 0;
  let occupied = 0;
  for (const s of spots) {
    const st = stable.get(s.id)?.state;
    if (st === true) occupied++;
    else if (st === false) free++;
  }
  return { channelId, total: spots.length, free, occupied, unknown: spots.length - free - occupied };
}

export function allSummaries(allowed) {
  return channelsWithSpots().filter((c) => allowed.has(c.id)).map((c) => ({ ...summary(c.id), name: c.name }));
}

/** תמונה מסומנת: פוליגונים בירוק/אדום ומלבני רכבים. */
export async function annotate(jpeg, spots, boxes = []) {
  const { width, height } = await sharp(jpeg).metadata();
  const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const fs = Math.max(14, Math.round(height / 30));
  const parts = spots.map((s) => {
    const occ = stable.get(s.id)?.state;
    const color = occ === true ? '#e5484d' : occ === false ? '#30a46c' : '#8b8d98';
    const pts = s.polygon.map(([x, y]) => `${(x * width).toFixed(1)},${(y * height).toFixed(1)}`).join(' ');
    const cx = (s.polygon.reduce((a, p) => a + p[0], 0) / s.polygon.length) * width;
    const cy = (s.polygon.reduce((a, p) => a + p[1], 0) / s.polygon.length) * height;
    return `<polygon points="${pts}" fill="${color}" fill-opacity="0.28" stroke="${color}" stroke-width="3"/>` +
      `<text x="${cx}" y="${cy}" font-size="${fs}" font-family="Arial" font-weight="bold" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke" text-anchor="middle" dominant-baseline="middle">${esc(s.name)}</text>`;
  });
  for (const b of boxes) {
    parts.push(`<rect x="${b.x1 * width}" y="${b.y1 * height}" width="${(b.x2 - b.x1) * width}" height="${(b.y2 - b.y1) * height}" fill="none" stroke="#ffd60a" stroke-width="2" stroke-dasharray="6 4"/>`);
  }
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${parts.join('')}</svg>`);
  return sharp(jpeg).composite([{ input: svg, top: 0, left: 0 }]).jpeg({ quality: 80 }).toBuffer();
}

async function processChannel(ch, cfg) {
  const spots = spotsForChannel(ch.id);
  if (!spots.length) return;
  const entry = live.get(ch.id) || { spots: new Map() };
  live.set(ch.id, entry);
  let jpeg;
  try {
    jpeg = await grab(ch);
    const det = await detectVehicles(jpeg, cfg.confidence);
    Object.assign(entry, { ts: Date.now(), jpeg, width: det.width, height: det.height, boxes: det.boxes, error: null });
  } catch (e) {
    entry.error = e.message;
    return;
  }

  const now = Date.now();
  const changes = [];
  for (const s of spots) {
    const overlap = bestOverlap(s.polygon, entry.boxes);
    const raw = overlap >= (s.threshold ?? cfg.threshold);
    let st = stable.get(s.id);
    if (!st) { st = new StableState(cfg.stableSec * 1000); stable.set(s.id, st); }
    st.stableMs = cfg.stableSec * 1000;
    const r = st.update(raw, now);
    entry.spots.set(s.id, { overlap, raw, state: st.state, pending: !!r.pending });
    if (r.initial) db.prepare('INSERT INTO parking_log(spot_id, ts, occupied) VALUES (?,?,?)').run(s.id, now, raw ? 1 : 0);
    if (r.changed) {
      db.prepare('INSERT INTO parking_log(spot_id, ts, occupied) VALUES (?,?,?)').run(s.id, now, r.to ? 1 : 0);
      changes.push({ spot: s, occupied: r.to });
    }
  }

  const sum = summary(ch.id);
  broadcast('parking-state', { channelId: ch.id, ...sum, spots: spots.map((s) => ({ id: s.id, state: stable.get(s.id)?.state ?? null })) });

  for (const { spot, occupied } of changes) {
    const type = occupied ? 'parking_taken' : 'parking_free';
    let snapshot = null;
    let image = null;
    if (!occupied) {
      image = await annotate(jpeg, spots).catch(() => jpeg);
      snapshot = (await saveSnapshot(ch.id, image)).file;
    }
    insertEvent({ channelId: ch.id, deviceId: ch.device_id, type, snapshot, details: { spotId: spot.id, spot: spot.name, free: sum.free, total: sum.total } });
    if (occupied || !spot.notify) {
      broadcast('event', { channelId: ch.id, type, spot: spot.name, ts: now });
      continue;
    }
    if (now - (lastAlert.get(spot.id) || 0) < cfg.cooldownSec * 1000) continue;
    lastAlert.set(spot.id, now);
    await notify('parking', { channelId: ch.id, spotId: spot.id, free: sum.free, total: sum.total, ts: now },
      `🅿️ ${spot.name} התפנתה – ${sum.free} פנויות מתוך ${sum.total} (${ch.name})`, inQuietHours(getSetting('quietHours')) ? null : image);
  }
}

async function tick() {
  const cfg = getSetting('parking');
  if (cfg.enabled && modelAvailable() && !running) {
    running = true;
    try {
      for (const ch of channelsWithSpots()) await processChannel(ch, cfg);
    } catch (e) {
      console.error('parking:', e.message);
    } finally {
      running = false;
    }
  }
  timer = setTimeout(tick, Math.max(2, cfg.intervalSec) * 1000);
}

export function startParking() {
  timer = setTimeout(tick, 4000);
}

export function stopParking() {
  clearTimeout(timer);
}

/** מאפס מצב חניות של ערוץ (אחרי עריכת הפוליגונים). */
export function resetChannel(channelId, removedSpotIds = []) {
  for (const id of removedSpotIds) { stable.delete(id); lastAlert.delete(id); }
  const e = live.get(channelId);
  if (e) e.spots.clear();
}

/** נתוני "תצוגת זיהוי" לערוץ. */
export function liveView(channelId) {
  const e = live.get(channelId);
  const spots = spotsForChannel(channelId);
  return {
    ts: e?.ts || null,
    error: e?.error || null,
    width: e?.width, height: e?.height,
    boxes: e?.boxes || [],
    spots: spots.map((s) => ({ id: s.id, name: s.name, ...(e?.spots.get(s.id) || {}), state: stable.get(s.id)?.state ?? null })),
    summary: summary(channelId),
  };
}

export const lastFrame = (channelId) => live.get(channelId)?.jpeg || null;

/** בדיקת זיהוי חד-פעמית (לכפתור "בדוק עכשיו" בעורך). */
export async function detectNow(channelId) {
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId);
  const cfg = getSetting('parking');
  const jpeg = await grab(ch);
  const det = await detectVehicles(jpeg, cfg.confidence);
  const entry = live.get(channelId) || { spots: new Map() };
  Object.assign(entry, { ts: Date.now(), jpeg, width: det.width, height: det.height, boxes: det.boxes, error: null });
  live.set(channelId, entry);
  for (const s of spotsForChannel(channelId)) {
    const overlap = bestOverlap(s.polygon, det.boxes);
    entry.spots.set(s.id, { ...(entry.spots.get(s.id) || {}), overlap, raw: overlap >= (s.threshold ?? cfg.threshold) });
  }
  return liveView(channelId);
}

/** היסטוריה ליום: אירועי שינוי וגרף פנויות לפי שעה. */
export function history(channelId, dayStart) {
  const dayEnd = dayStart + 86400000;
  const spots = spotsForChannel(channelId);
  const ids = spots.map((s) => s.id);
  if (!ids.length) return { spots: [], log: [], hourly: [] };
  const ph = ids.map(() => '?').join(',');
  // המצב בתחילת היום = הרשומה האחרונה לפני כן
  const initial = new Map();
  for (const id of ids) {
    const row = db.prepare('SELECT occupied FROM parking_log WHERE spot_id = ? AND ts < ? ORDER BY ts DESC LIMIT 1').get(id, dayStart);
    initial.set(id, row ? !!row.occupied : null);
  }
  const log = db.prepare(`SELECT spot_id, ts, occupied FROM parking_log WHERE spot_id IN (${ph}) AND ts >= ? AND ts < ? ORDER BY ts`)
    .all(...ids, dayStart, dayEnd);
  const state = new Map(initial);
  const hourly = [];
  let li = 0;
  for (let h = 0; h < 24; h++) {
    const hEnd = dayStart + (h + 1) * 3600000;
    // דגימה כל 5 דקות בתוך השעה – ממוצע פנויות
    let sumFree = 0;
    let samples = 0;
    const points = [];
    const now = Date.now();
    for (let t = dayStart + h * 3600000; t < hEnd && t <= now; t += 300000) points.push(t);
    // בשעה הנוכחית – גם דגימה של הרגע הזה, כדי שיופיע נתון כבר מהדקות הראשונות
    if (now >= dayStart + h * 3600000 && now < hEnd) points.push(now);
    for (const t of points) {
      while (li < log.length && log[li].ts <= t) { state.set(log[li].spot_id, !!log[li].occupied); li++; }
      const known = [...state.values()].filter((v) => v !== null);
      if (!known.length) continue;
      sumFree += known.filter((v) => !v).length;
      samples++;
    }
    hourly.push({ hour: h, avgFree: samples ? Math.round((sumFree / samples) * 10) / 10 : null });
  }
  const names = new Map(spots.map((s) => [s.id, s.name]));
  return {
    total: spots.length,
    spots: spots.map((s) => ({ id: s.id, name: s.name })),
    log: log.map((l) => ({ spot: names.get(l.spot_id), spotId: l.spot_id, ts: l.ts, occupied: !!l.occupied })),
    hourly,
  };
}
