import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { db } from '../db.js';
import { HttpError, int } from '../util.js';
import { allowedChannelIds, assertChannel, requireAdmin } from '../auth.js';
import { channelWithDevice, reolinkFor, onvifFor, streamName } from '../devices.js';
import { frameJpeg, addTempStream, removeTempStream, tempStreamInfo } from '../go2rtc.js';
import { getHealth, runHealthCheck } from '../health.js';
import { sseHandler } from '../notify.js';
import { SNAP_DIR, CLIP_DIR, FFMPEG_BIN } from '../config.js';
import { locateFile } from '../adapters/reolink.js';
import { summary } from '../parking.js';

const r = Router();

// ---------- ערוצים לצפייה ----------

r.get('/channels', (req, res) => {
  const allowed = allowedChannelIds(req.user);
  const rows = db.prepare(`SELECT c.id, c.name, c.idx, c.ptz, c.motion_alerts, c.sort, d.id AS device_id, d.name AS device_name, d.type AS device_type
    FROM channels c JOIN devices d ON d.id = c.device_id WHERE c.enabled = 1 AND d.enabled = 1 ORDER BY d.id, c.sort, c.idx`).all();
  res.json({
    channels: rows.filter((c) => allowed.has(c.id)).map((c) => {
      const p = summary(c.id);
      return {
        ...c, ptz: !!c.ptz, motion_alerts: !!c.motion_alerts,
        streams: { main: streamName(c.id, 'main'), sub: streamName(c.id, 'sub') },
        history: c.device_type === 'reolink',
        parking: p.total ? p : null,
      };
    }),
  });
});

/** צילום מסך להורדה */
r.get('/channels/:id/snapshot.jpg', async (req, res) => {
  const id = int(req.params.id);
  assertChannel(req.user, id);
  const { ch, device } = channelWithDevice(id);
  const q = req.query.q === 'sub' ? 'sub' : 'main';
  let jpeg;
  if (device.type === 'reolink') {
    jpeg = await reolinkFor(device).snapshot(ch.idx, q).catch(() => frameJpeg(streamName(id, q)));
  } else {
    jpeg = await frameJpeg(streamName(id, q));
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'no-store');
  if (req.query.download) res.attachment(`${ch.name}_${stamp}.jpg`);
  res.send(jpeg);
});

// ---------- PTZ ----------

const PTZ_OPS = ['Left', 'Right', 'Up', 'Down', 'ZoomInc', 'ZoomDec', 'Stop', 'ToPos'];

r.post('/ptz/:id', async (req, res) => {
  const id = int(req.params.id);
  assertChannel(req.user, id);
  const { ch, device } = channelWithDevice(id);
  if (!ch.ptz) throw new HttpError(400, 'PTZ לא מופעל בערוץ זה');
  const op = String(req.body.op);
  if (!PTZ_OPS.includes(op)) throw new HttpError(400, 'פעולה לא תקינה');
  const speed = Math.min(64, Math.max(1, int(req.body.speed, 25)));
  if (device.type === 'reolink') await reolinkFor(device).ptz(ch.idx, op, speed, req.body.preset != null ? int(req.body.preset) : undefined);
  else if (device.type === 'onvif') {
    if (op === 'ToPos') await onvifFor(device).gotoPreset(ch.onvif_main, String(req.body.preset));
    else await onvifFor(device).ptz(ch.onvif_main, op, speed);
  } else throw new HttpError(400, 'PTZ לא נתמך בסוג מכשיר זה');
  res.json({ ok: true });
});

r.get('/ptz/:id/presets', async (req, res) => {
  const id = int(req.params.id);
  assertChannel(req.user, id);
  const { ch, device } = channelWithDevice(id);
  let presets = [];
  try {
    if (device.type === 'reolink') presets = await reolinkFor(device).ptzPresets(ch.idx);
    else if (device.type === 'onvif') presets = await onvifFor(device).presets(ch.onvif_main);
  } catch { /* אין נקודות שמורות */ }
  res.json({ presets });
});

// ---------- אירועים ----------

r.get('/events/stream', sseHandler);

r.get('/events', (req, res) => {
  const allowed = allowedChannelIds(req.user);
  const from = int(req.query.from, Date.now() - 86400000);
  const to = int(req.query.to, Date.now() + 60000);
  const limit = Math.min(500, int(req.query.limit, 200));
  const params = [from, to];
  let where = 'e.ts >= ? AND e.ts < ?';
  if (req.query.channel) { where += ' AND e.channel_id = ?'; params.push(int(req.query.channel)); }
  if (req.query.type) {
    const types = String(req.query.type).split(',').filter(Boolean);
    where += ` AND e.type IN (${types.map(() => '?').join(',')})`;
    params.push(...types);
  }
  const rows = db.prepare(`SELECT e.*, c.name AS channel_name, d.name AS device_name FROM events e
    LEFT JOIN channels c ON c.id = e.channel_id LEFT JOIN devices d ON d.id = e.device_id
    WHERE ${where} ORDER BY e.ts DESC LIMIT ${limit}`).all(...params);
  res.json({
    events: rows
      .filter((e) => (e.channel_id ? allowed.has(e.channel_id) : req.user.role === 'admin'))
      .map((e) => ({ ...e, details: e.details ? JSON.parse(e.details) : null })),
  });
});

r.get('/events/:id/snapshot.jpg', (req, res) => {
  const e = db.prepare('SELECT * FROM events WHERE id = ?').get(int(req.params.id));
  if (!e?.snapshot) throw new HttpError(404, 'אין צילום לאירוע');
  if (e.channel_id) assertChannel(req.user, e.channel_id);
  const file = path.resolve(SNAP_DIR, e.snapshot);
  if (!file.startsWith(path.resolve(SNAP_DIR)) || !fs.existsSync(file)) throw new HttpError(404, 'הצילום נמחק');
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(file);
});

// ---------- בריאות ----------

r.get('/health', async (req, res) => {
  let h = getHealth();
  if (req.query.refresh || !h.checkedAt) h = await runHealthCheck();
  const allowed = allowedChannelIds(req.user);
  const devices = req.user.role === 'admin'
    ? h.devices
    : h.devices.map((d) => ({ id: d.id, name: d.name, online: d.online, channels: d.channels.filter((c) => allowed.has(c.id)) }))
      .filter((d) => d.channels.length);
  const { neolink, ...rest } = h;
  res.json({ ...rest, ...(req.user.role === 'admin' ? { neolink } : {}), devices });
});

// ---------- היסטוריה (הקלטות מה-NVR) ----------

function reolinkChannel(user, idParam) {
  const id = int(idParam);
  assertChannel(user, id);
  const { ch, device } = channelWithDevice(id);
  if (device.type !== 'reolink') throw new HttpError(400, 'היסטוריית הקלטות זמינה כרגע רק במכשירי Reolink');
  return { id, ch, device, client: reolinkFor(device) };
}

const filesCache = new Map(); // `${ch}:${dayStart}:${stream}` → { at, files }

async function dayFiles(client, ch, dayStart, stream = 'main') {
  const key = `${ch.id}:${dayStart}:${stream}`;
  const c = filesCache.get(key);
  const isToday = Date.now() - dayStart < 86400000;
  if (c && Date.now() - c.at < (isToday ? 30000 : 600000)) return c.files;
  const files = await client.recordings(ch.idx, dayStart, dayStart + 86400000, stream);
  filesCache.set(key, { at: Date.now(), files });
  if (filesCache.size > 200) filesCache.delete(filesCache.keys().next().value);
  return files;
}

function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) throw new HttpError(400, 'תאריך לא תקין');
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
}

r.get('/playback/:id/days', async (req, res) => {
  const { ch, client } = reolinkChannel(req.user, req.params.id);
  const year = int(req.query.year);
  const month = int(req.query.month);
  if (!year || !month) throw new HttpError(400, 'חסר חודש');
  res.json({ days: await client.recordingDays(ch.idx, year, month) });
});

r.get('/playback/:id/files', async (req, res) => {
  const { id, ch, client } = reolinkChannel(req.user, req.params.id);
  const dayStart = parseDay(req.query.date);
  const files = await dayFiles(client, ch, dayStart);
  const events = db.prepare('SELECT id, type, ts, end_ts, snapshot FROM events WHERE channel_id = ? AND ts >= ? AND ts < ? ORDER BY ts')
    .all(id, dayStart, dayStart + 86400000);
  res.json({ dayStart, files: files.map(({ start, end, size, type }) => ({ start, end, size, type })), events });
});

r.post('/playback/:id/start', async (req, res) => {
  const { id, ch, client } = reolinkChannel(req.user, req.params.id);
  const ts = Number(req.body.ts);
  if (!Number.isFinite(ts)) throw new HttpError(400, 'זמן לא תקין');
  const quality = req.body.quality === 'sub' ? 'sub' : 'main';
  const d = new Date(ts);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const files = await dayFiles(client, ch, dayStart);
  const loc = locateFile(files, ts);
  if (!loc) throw new HttpError(404, 'אין הקלטה מהנקודה הזו והלאה ביום זה');
  if (req.body.previous) await removeTempStream(String(req.body.previous)).catch(() => {});
  const name = `pb_${crypto.randomBytes(8).toString('hex')}`;
  await addTempStream(name, client.playbackUrl(ch.idx, loc.file.name, loc.offset, quality), req.user.id, id);
  res.json({ stream: name, startTs: loc.file.start + loc.offset * 1000, fileStart: loc.file.start, fileEnd: loc.file.end });
});

r.delete('/playback/stream/:name', async (req, res) => {
  const t = tempStreamInfo(req.params.name);
  if (t && t.owner === req.user.id) await removeTempStream(req.params.name);
  res.json({ ok: true });
});

function runFfmpeg(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG_BIN, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.on('exit', (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || `ffmpeg ${code}`)); });
    p.on('error', reject);
  });
}

const MAX_CLIP_MIN = 30;

r.get('/playback/:id/download', async (req, res) => {
  const { ch, client } = reolinkChannel(req.user, req.params.id);
  const start = Number(req.query.start);
  const end = Number(req.query.end);
  if (!(end > start)) throw new HttpError(400, 'טווח לא תקין');
  if (end - start > MAX_CLIP_MIN * 60000) throw new HttpError(400, `ניתן להוריד עד ${MAX_CLIP_MIN} דקות בכל פעם`);
  const d = new Date(start);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  let files = await dayFiles(client, ch, dayStart);
  if (new Date(end).getDate() !== d.getDate()) files = files.concat(await dayFiles(client, ch, dayStart + 86400000));
  const parts = files.filter((f) => f.end > start && f.start < end);
  if (!parts.length) throw new HttpError(404, 'אין הקלטה בטווח שנבחר');

  const job = crypto.randomBytes(6).toString('hex');
  const tmp = [];
  try {
    for (const [i, f] of parts.entries()) {
      const seek = Math.max(0, (start - f.start) / 1000);
      const dur = (Math.min(end, f.end) - Math.max(start, f.start)) / 1000;
      const out = path.join(CLIP_DIR, `${job}_${i}.mp4`);
      try {
        // הורדה ישירה של הקובץ וחיתוך
        const url = await client.downloadUrl(ch.idx, f);
        await runFfmpeg(['-ss', String(seek), '-i', url, '-t', String(dur), '-c', 'copy', '-movflags', '+faststart', out], 10 * 60000);
      } catch {
        // גיבוי: הקלטת זרם הניגון (בזמן אמת)
        await runFfmpeg(['-i', client.playbackUrl(ch.idx, f.name, seek), '-t', String(dur), '-c', 'copy', '-movflags', '+faststart', out], (dur + 120) * 1000);
      }
      tmp.push(out);
    }
    let final = tmp[0];
    if (tmp.length > 1) {
      const list = path.join(CLIP_DIR, `${job}_list.txt`);
      fs.writeFileSync(list, tmp.map((p) => `file '${p.replaceAll('\\', '/')}'`).join('\n'));
      tmp.push(list);
      final = path.join(CLIP_DIR, `${job}_all.mp4`);
      await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', final], 5 * 60000);
      tmp.push(final);
    }
    const stamp = new Date(start).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    await new Promise((resolve, reject) => res.download(final, `${ch.name}_${stamp}.mp4`, (e) => (e ? reject(e) : resolve())));
  } finally {
    for (const f of tmp) fs.rm(f, { force: true }, () => {});
  }
});

// ---------- בדיקה ידנית של בריאות (מנהל) ----------
r.post('/health/refresh', requireAdmin, async (req, res) => res.json(await runHealthCheck()));

export default r;
