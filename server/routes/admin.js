import { Router } from 'express';
import { db, getSetting, setSetting, tx } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';
import { HttpError, int } from '../util.js';
import { createUser, setPassword } from '../auth.js';
import { getDevice, getChannel, invalidateDevice } from '../devices.js';
import { ReolinkClient } from '../adapters/reolink.js';
import { probe as onvifProbe, discover } from '../adapters/generic.js';
import { syncStreams } from '../go2rtc.js';
import { syncNeolink, testNeolink, parseChannelList, UID_RE, MAX_CHANNEL } from '../neolink.js';
import { reachability, runHealthCheck } from '../health.js';
import { resetDeviceListeners } from '../events.js';
import { sendTelegram } from '../notify.js';
import { resetChannel } from '../parking.js';

const r = Router();

const TYPES = ['reolink', 'onvif', 'rtsp', 'reolink_uid'];
// סוגים שאין להם כתובת IP (RTSP ידני: הכתובות בערוצים; UID: דרך שרתי Reolink)
const NO_HOST = new Set(['rtsp', 'reolink_uid']);

/** מעדכן את Neolink ואת go2rtc אחרי שינוי מכשירים/ערוצים. */
async function syncAll() {
  await syncNeolink().catch((e) => console.error('neolink:', e.message));
  await syncStreams();
}

function publicDevice(d) {
  const { password_enc: _p, ...rest } = d;
  return { ...rest, https: !!d.https, enabled: !!d.enabled, hasPassword: !!d.password_enc };
}

function publicChannel(c) {
  const { main_url_enc: m, sub_url_enc: s, ...rest } = c;
  return { ...rest, enabled: !!c.enabled, motion_alerts: !!c.motion_alerts, ptz: !!c.ptz, hasMainUrl: !!m, hasSubUrl: !!s };
}

/** אימות וניקוי שדות מכשיר מגוף הבקשה. */
function readDeviceBody(body, existing) {
  const type = body.type ?? existing?.type;
  if (!TYPES.includes(type)) throw new HttpError(400, 'סוג מכשיר לא תקין');
  const name = String(body.name ?? existing?.name ?? '').trim();
  if (!name) throw new HttpError(400, 'חסר שם למכשיר');
  const host = String(body.host ?? existing?.host ?? '').trim();
  if (!NO_HOST.has(type) && !/^[a-zA-Z0-9.\-:\[\]]+$/.test(host)) throw new HttpError(400, 'כתובת IP / שם מארח לא תקין');
  const uid = String(body.uid ?? existing?.uid ?? '').replace(/\s+/g, '');
  if (type === 'reolink_uid' && !UID_RE.test(uid)) throw new HttpError(400, 'UID לא תקין (אותיות באנגלית ומספרים, כמו שמופיע באפליקציה של Reolink)');
  let channelList = [];
  if (type === 'reolink_uid' && !existing) {
    try { channelList = parseChannelList(body.channel_list || '1'); } catch (e) { throw new HttpError(400, e.message); }
    if (!channelList.length) throw new HttpError(400, 'חסרים מספרי ערוצים');
  }
  const https = body.https != null ? !!body.https : !!existing?.https;
  const password = body.password ? String(body.password) : existing ? decrypt(existing.password_enc) : '';
  return {
    name, type, host: NO_HOST.has(type) ? '' : host, https, uid: type === 'reolink_uid' ? uid : '', channelList,
    http_port: int(body.http_port, existing?.http_port ?? (https ? 443 : 80)),
    rtsp_port: int(body.rtsp_port, existing?.rtsp_port ?? 554),
    onvif_port: int(body.onvif_port, existing?.onvif_port ?? 8000),
    username: String(body.username ?? existing?.username ?? ''),
    password,
    live_protocol: ['rtsp', 'flv'].includes(body.live_protocol) ? body.live_protocol : existing?.live_protocol || 'rtsp',
    enabled: body.enabled != null ? !!body.enabled : existing ? !!existing.enabled : true,
  };
}

/** מתחבר למכשיר ומחזיר מידע וערוצים (בלי לשמור). */
async function probeDevice(cfg) {
  if (cfg.type === 'reolink') {
    const client = new ReolinkClient({ host: cfg.host, port: cfg.http_port, https: cfg.https, username: cfg.username, password: cfg.password, rtspPort: cfg.rtsp_port });
    try {
      const { info, channels } = await client.channels();
      return { info: { model: info.model, name: info.name, firmware: info.firmVer, channels: info.channelNum }, channels };
    } finally {
      await client.logout();
    }
  }
  if (cfg.type === 'onvif') {
    const res = await onvifProbe({ host: cfg.host, port: cfg.onvif_port, username: cfg.username, password: cfg.password, rtspPort: cfg.rtsp_port });
    return { info: res.info, channels: res.channels.map(({ mainUrl, subUrl, ...c }) => c), raw: res.channels };
  }
  if (cfg.type === 'reolink_uid') {
    const list = cfg.channelList.length ? cfg.channelList : [0];
    const r = await testNeolink({ uid: cfg.uid, username: cfg.username, password: cfg.password, channel: list[0] });
    return {
      info: { model: r.model, firmware: r.firmware },
      channels: list.map((idx, i) => ({ idx, name: `ערוץ ${idx + 1}`, online: i === 0 ? true : null })),
      preview: `data:image/jpeg;base64,${r.jpeg.toString('base64')}`,
    };
  }
  return { info: {}, channels: [] };
}

function portsFor(cfg) {
  const list = [];
  if (cfg.type !== 'onvif') list.push({ port: cfg.http_port, label: cfg.https ? 'HTTPS' : 'HTTP' });
  list.push({ port: cfg.rtsp_port, label: 'RTSP' });
  if (cfg.type !== 'rtsp') list.push({ port: cfg.onvif_port, label: 'ONVIF' });
  return list;
}

/** מייבא/מעדכן ערוצים של מכשיר לפי תוצאת probe. ערוצים קיימים שומרים שם והגדרות. */
async function importChannels(deviceId, cfg) {
  const result = cfg.type === 'onvif'
    ? await onvifProbe({ host: cfg.host, port: cfg.onvif_port, username: cfg.username, password: cfg.password, rtspPort: cfg.rtsp_port })
    : await probeDevice(cfg);
  const chans = result.channels;
  tx(() => {
    for (const c of chans) {
      const exists = db.prepare('SELECT id FROM channels WHERE device_id = ? AND idx = ?').get(deviceId, c.idx);
      if (exists) {
        if (cfg.type === 'onvif') {
          db.prepare('UPDATE channels SET main_url_enc = ?, sub_url_enc = ?, onvif_main = ?, onvif_sub = ? WHERE id = ?')
            .run(encrypt(c.mainUrl), encrypt(c.subUrl), c.mainToken, c.subToken, exists.id);
        }
        continue;
      }
      db.prepare(`INSERT INTO channels(device_id, idx, name, main_url_enc, sub_url_enc, onvif_main, onvif_sub, enabled, ptz, sort)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
        deviceId, c.idx, c.name,
        c.mainUrl ? encrypt(c.mainUrl) : '', c.subUrl ? encrypt(c.subUrl) : '',
        c.mainToken || null, c.subToken || null,
        c.online === false ? 0 : 1, c.ptz ? 1 : 0, c.idx,
      );
    }
  });
  return chans.length;
}

// ---------- מכשירים ----------

r.get('/devices', (req, res) => {
  const devices = db.prepare('SELECT * FROM devices ORDER BY id').all().map(publicDevice);
  const channels = db.prepare('SELECT * FROM channels ORDER BY device_id, sort, idx').all().map(publicChannel);
  res.json({ devices: devices.map((d) => ({ ...d, channels: channels.filter((c) => c.device_id === d.id) })) });
});

r.post('/devices/test', async (req, res) => {
  const existing = req.body.id ? getDevice(int(req.body.id)) : null;
  const cfg = readDeviceBody(req.body, existing);
  if (existing && cfg.type === 'reolink_uid') {
    cfg.channelList = db.prepare('SELECT idx FROM channels WHERE device_id = ? ORDER BY enabled DESC, idx').all(existing.id).map((c) => c.idx);
  }
  const reach = NO_HOST.has(cfg.type) ? null : await reachability(cfg.host, portsFor(cfg));
  try {
    const { info, channels, preview } = await probeDevice(cfg);
    res.json({ ok: true, info, channels, reach, preview });
  } catch (e) {
    res.json({ ok: false, error: e.message, reach });
  }
});

r.post('/devices/reachability', async (req, res) => {
  const cfg = readDeviceBody({ name: 'x', ...req.body });
  res.json(await reachability(cfg.host, portsFor(cfg)));
});

r.post('/devices/discover', async (req, res) => {
  res.json({ devices: await discover(5000) });
});

r.post('/devices', async (req, res) => {
  const cfg = readDeviceBody(req.body);
  const info = db.prepare(`INSERT INTO devices(name, type, host, uid, http_port, https, rtsp_port, onvif_port, username, password_enc, live_protocol, enabled, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(cfg.name, cfg.type, cfg.host, cfg.uid, cfg.http_port, cfg.https ? 1 : 0, cfg.rtsp_port, cfg.onvif_port,
    cfg.username, encrypt(cfg.password), cfg.live_protocol, cfg.enabled ? 1 : 0, Date.now());
  const id = Number(info.lastInsertRowid);
  let imported = 0;
  let importError = null;
  if (cfg.type === 'reolink_uid') {
    // דרך UID אי אפשר לשאול את ה-NVR אילו ערוצים יש – יוצרים את הערוצים שהוזנו
    const ins = db.prepare('INSERT INTO channels(device_id, idx, name, sort) VALUES (?,?,?,?)');
    tx(() => { for (const idx of cfg.channelList) ins.run(id, idx, `ערוץ ${idx + 1}`, idx); });
    imported = cfg.channelList.length;
  } else if (cfg.type !== 'rtsp') {
    try { imported = await importChannels(id, cfg); } catch (e) { importError = e.message; }
  }
  await syncAll();
  runHealthCheck().catch(() => {});
  res.json({ id, imported, importError });
});

r.put('/devices/:id', async (req, res) => {
  const existing = getDevice(int(req.params.id));
  const cfg = readDeviceBody(req.body, existing);
  db.prepare(`UPDATE devices SET name=?, type=?, host=?, uid=?, http_port=?, https=?, rtsp_port=?, onvif_port=?, username=?, password_enc=?, live_protocol=?, enabled=? WHERE id=?`)
    .run(cfg.name, cfg.type, cfg.host, cfg.uid, cfg.http_port, cfg.https ? 1 : 0, cfg.rtsp_port, cfg.onvif_port, cfg.username, encrypt(cfg.password),
      cfg.live_protocol, cfg.enabled ? 1 : 0, existing.id);
  await invalidateDevice(existing.id);
  resetDeviceListeners(existing.id);
  await syncAll();
  runHealthCheck().catch(() => {});
  res.json({ ok: true });
});

r.post('/devices/:id/sync-channels', async (req, res) => {
  const d = getDevice(int(req.params.id));
  if (NO_HOST.has(d.type)) throw new HttpError(400, 'בסוג מכשיר זה מוסיפים ערוצים ידנית ("+ ערוץ")');
  const n = await importChannels(d.id, readDeviceBody({}, d));
  await syncAll();
  res.json({ ok: true, channels: n });
});

r.delete('/devices/:id', async (req, res) => {
  const d = getDevice(int(req.params.id));
  db.prepare('DELETE FROM devices WHERE id = ?').run(d.id);
  await invalidateDevice(d.id);
  resetDeviceListeners(d.id);
  await syncAll();
  res.json({ ok: true });
});

// ---------- ערוצים ----------

r.post('/devices/:id/channels', async (req, res) => {
  const d = getDevice(int(req.params.id));
  if (d.type === 'reolink_uid') {
    const num = int(req.body.channel, 0);
    if (num < 1 || num > MAX_CHANNEL) throw new HttpError(400, `מספר ערוץ חייב להיות בין 1 ל-${MAX_CHANNEL}`);
    if (db.prepare('SELECT 1 FROM channels WHERE device_id = ? AND idx = ?').get(d.id, num - 1)) throw new HttpError(409, `ערוץ ${num} כבר קיים`);
    const chName = String(req.body.name || '').trim() || `ערוץ ${num}`;
    db.prepare('INSERT INTO channels(device_id, idx, name, sort) VALUES (?,?,?,?)').run(d.id, num - 1, chName, num - 1);
    await syncAll();
    return res.json({ ok: true });
  }
  const name = String(req.body.name || '').trim();
  const mainUrl = String(req.body.main_url || '').trim();
  if (!name || !mainUrl) throw new HttpError(400, 'חובה שם וכתובת זרם ראשי');
  const max = db.prepare('SELECT COALESCE(MAX(idx), -1) AS m FROM channels WHERE device_id = ?').get(d.id).m;
  db.prepare('INSERT INTO channels(device_id, idx, name, main_url_enc, sub_url_enc, sort) VALUES (?,?,?,?,?,?)')
    .run(d.id, max + 1, name, encrypt(mainUrl), encrypt(String(req.body.sub_url || '').trim()), max + 1);
  await syncAll();
  res.json({ ok: true });
});

r.put('/channels/:id', async (req, res) => {
  const c = getChannel(int(req.params.id));
  const b = req.body || {};
  const name = b.name != null ? String(b.name).trim() || c.name : c.name;
  db.prepare('UPDATE channels SET name=?, enabled=?, motion_alerts=?, ptz=?, sort=? WHERE id=?').run(
    name,
    b.enabled != null ? (b.enabled ? 1 : 0) : c.enabled,
    b.motion_alerts != null ? (b.motion_alerts ? 1 : 0) : c.motion_alerts,
    b.ptz != null ? (b.ptz ? 1 : 0) : c.ptz,
    int(b.sort, c.sort),
    c.id,
  );
  if (b.main_url) db.prepare('UPDATE channels SET main_url_enc = ? WHERE id = ?').run(encrypt(String(b.main_url).trim()), c.id);
  if (b.sub_url != null && b.sub_url !== '') db.prepare('UPDATE channels SET sub_url_enc = ? WHERE id = ?').run(encrypt(String(b.sub_url).trim()), c.id);
  await syncAll();
  res.json({ ok: true });
});

r.delete('/channels/:id', async (req, res) => {
  const c = getChannel(int(req.params.id));
  db.prepare('DELETE FROM channels WHERE id = ?').run(c.id);
  resetChannel(c.id);
  await syncAll();
  res.json({ ok: true });
});

// ---------- משתמשים ----------

r.get('/users', (req, res) => {
  const users = db.prepare('SELECT id, username, role, created_at FROM users ORDER BY id').all();
  const links = db.prepare('SELECT user_id, channel_id FROM user_channels').all();
  res.json({ users: users.map((u) => ({ ...u, channels: links.filter((l) => l.user_id === u.id).map((l) => l.channel_id) })) });
});

function setUserChannels(userId, channels) {
  db.prepare('DELETE FROM user_channels WHERE user_id = ?').run(userId);
  const ins = db.prepare('INSERT OR IGNORE INTO user_channels(user_id, channel_id) SELECT ?, id FROM channels WHERE id = ?');
  for (const ch of channels || []) ins.run(userId, int(ch));
}

r.post('/users', (req, res) => {
  const { username, password, role, channels } = req.body || {};
  const id = tx(() => {
    const uid = createUser(username, password, role);
    setUserChannels(uid, channels);
    return uid;
  });
  res.json({ id });
});

r.put('/users/:id', (req, res) => {
  const id = int(req.params.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) throw new HttpError(404, 'המשתמש לא נמצא');
  const { role, password, channels } = req.body || {};
  if (role && role !== user.role) {
    if (!['admin', 'viewer'].includes(role)) throw new HttpError(400, 'תפקיד לא תקין');
    if (user.role === 'admin' && db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n <= 1) {
      throw new HttpError(400, 'חייב להישאר לפחות מנהל אחד');
    }
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  }
  if (password) setPassword(id, password);
  if (channels) setUserChannels(id, channels);
  res.json({ ok: true });
});

r.delete('/users/:id', (req, res) => {
  const id = int(req.params.id);
  if (id === req.user.id) throw new HttpError(400, 'לא ניתן למחוק את המשתמש שלך');
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) throw new HttpError(404, 'המשתמש לא נמצא');
  if (user.role === 'admin' && db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n <= 1) {
    throw new HttpError(400, 'חייב להישאר לפחות מנהל אחד');
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ---------- הגדרות ----------

r.get('/settings', (req, res) => {
  const tg = getSetting('telegram');
  res.json({
    telegram: { enabled: !!tg.enabled, chatId: tg.chatId, hasToken: !!tg.botTokenEnc },
    quietHours: getSetting('quietHours'),
    motion: getSetting('motion'),
    parking: getSetting('parking'),
    retention: getSetting('retention'),
  });
});

const clamp = (v, min, max, def) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

r.put('/settings', (req, res) => {
  const b = req.body || {};
  if (b.telegram) {
    const cur = getSetting('telegram');
    setSetting('telegram', {
      enabled: !!b.telegram.enabled,
      chatId: String(b.telegram.chatId ?? cur.chatId).trim(),
      botTokenEnc: b.telegram.botToken ? encrypt(String(b.telegram.botToken).trim()) : cur.botTokenEnc,
    });
  }
  if (b.quietHours) {
    const t = (s, d) => (/^\d{1,2}:\d{2}$/.test(String(s)) ? String(s) : d);
    setSetting('quietHours', { enabled: !!b.quietHours.enabled, start: t(b.quietHours.start, '23:00'), end: t(b.quietHours.end, '06:00') });
  }
  if (b.motion) {
    const cur = getSetting('motion');
    setSetting('motion', {
      pollSec: clamp(b.motion.pollSec, 1, 60, cur.pollSec),
      cooldownSec: clamp(b.motion.cooldownSec, 0, 3600, cur.cooldownSec),
      types: Array.isArray(b.motion.types) ? b.motion.types.filter((x) => typeof x === 'string') : cur.types,
    });
  }
  if (b.parking) {
    const cur = getSetting('parking');
    setSetting('parking', {
      enabled: b.parking.enabled != null ? !!b.parking.enabled : cur.enabled,
      intervalSec: clamp(b.parking.intervalSec, 2, 120, cur.intervalSec),
      stableSec: clamp(b.parking.stableSec, 0, 600, cur.stableSec),
      threshold: clamp(b.parking.threshold, 0.05, 0.95, cur.threshold),
      confidence: clamp(b.parking.confidence, 0.1, 0.9, cur.confidence),
      cooldownSec: clamp(b.parking.cooldownSec, 0, 3600, cur.cooldownSec),
    });
  }
  if (b.retention) setSetting('retention', { eventsDays: clamp(b.retention.eventsDays, 1, 365, 30) });
  res.json({ ok: true });
});

r.post('/settings/telegram/test', async (req, res) => {
  const cur = getSetting('telegram');
  const override = {
    chatId: String(req.body.chatId || cur.chatId || '').trim(),
    botToken: req.body.botToken ? String(req.body.botToken).trim() : decrypt(cur.botTokenEnc),
  };
  await sendTelegram('✅ הודעת בדיקה ממערכת המצלמות', null, { force: true, override });
  res.json({ ok: true });
});

export default r;
