import { Router } from 'express';
import { db, getSetting, tx } from '../db.js';
import { HttpError, int } from '../util.js';
import { allowedChannelIds, assertChannel, requireAdmin } from '../auth.js';
import { getChannel, streamName, channelWithDevice, reolinkFor } from '../devices.js';
import { frameJpeg } from '../go2rtc.js';
import { allSummaries, annotate, detectNow, history, lastFrame, liveView, resetChannel, spotsForChannel } from '../parking.js';

const r = Router();

r.get('/status', (req, res) => {
  res.json({ enabled: getSetting('parking').enabled, channels: allSummaries(allowedChannelIds(req.user)) });
});

r.get('/channel/:id', (req, res) => {
  const id = int(req.params.id);
  assertChannel(req.user, id);
  res.json({ channel: { id, name: getChannel(id).name }, spots: spotsForChannel(id), live: liveView(id) });
});

/** התמונה האחרונה שנותחה, עם סימון חניות (או בלי, ל-?raw=1). */
r.get('/channel/:id/frame.jpg', async (req, res) => {
  const id = int(req.params.id);
  assertChannel(req.user, id);
  let jpeg = lastFrame(id);
  if (!jpeg || req.query.fresh) {
    const { ch, device } = channelWithDevice(id);
    jpeg = device.type === 'reolink'
      ? await reolinkFor(device).snapshot(ch.idx, 'sub').catch(() => frameJpeg(streamName(id, 'sub')))
      : await frameJpeg(streamName(id, 'sub'));
  }
  if (!req.query.raw) {
    const view = liveView(id);
    jpeg = await annotate(jpeg, spotsForChannel(id), req.query.boxes ? view.boxes : []);
  }
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'no-store');
  res.send(jpeg);
});

r.get('/channel/:id/history', (req, res) => {
  const id = int(req.params.id);
  assertChannel(req.user, id);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(req.query.date || ''));
  if (!m) throw new HttpError(400, 'תאריך לא תקין');
  const dayStart = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  res.json(history(id, dayStart));
});

// ---------- עריכה (מנהל) ----------

r.post('/channel/:id/detect', requireAdmin, async (req, res) => {
  res.json(await detectNow(int(req.params.id)));
});

function validPolygon(p) {
  return Array.isArray(p) && p.length >= 3 && p.length <= 20 &&
    p.every((pt) => Array.isArray(pt) && pt.length === 2 && pt.every((v) => Number.isFinite(v) && v >= 0 && v <= 1));
}

/** שמירת כל החניות של ערוץ. חניה עם id קיים מתעדכנת (ושומרת היסטוריה), חדשות נוספות, חסרות נמחקות. */
r.put('/channel/:id/spots', requireAdmin, (req, res) => {
  const id = int(req.params.id);
  getChannel(id);
  const spots = req.body?.spots;
  if (!Array.isArray(spots) || spots.length > 100) throw new HttpError(400, 'רשימת חניות לא תקינה');
  for (const s of spots) {
    if (!String(s.name || '').trim()) throw new HttpError(400, 'לכל חניה צריך שם');
    if (!validPolygon(s.polygon)) throw new HttpError(400, `הסימון של "${s.name}" לא תקין (3–20 נקודות)`);
  }
  const existing = new Set(db.prepare('SELECT id FROM parking_spots WHERE channel_id = ?').all(id).map((x) => x.id));
  const kept = new Set();
  tx(() => {
    spots.forEach((s, i) => {
      const threshold = s.threshold == null || s.threshold === '' ? null : Math.min(0.95, Math.max(0.05, Number(s.threshold)));
      const vals = [String(s.name).trim(), JSON.stringify(s.polygon), s.notify === false ? 0 : 1, threshold, i];
      if (s.id && existing.has(s.id)) {
        db.prepare('UPDATE parking_spots SET name=?, polygon=?, notify=?, threshold=?, sort=? WHERE id=?').run(...vals, s.id);
        kept.add(s.id);
      } else {
        db.prepare('INSERT INTO parking_spots(name, polygon, notify, threshold, sort, channel_id) VALUES (?,?,?,?,?,?)').run(...vals, id);
      }
    });
    for (const old of existing) if (!kept.has(old)) db.prepare('DELETE FROM parking_spots WHERE id = ?').run(old);
  });
  resetChannel(id, [...existing].filter((x) => !kept.has(x)));
  res.json({ ok: true, spots: spotsForChannel(id) });
});

export default r;
