// Neolink (ניסיוני): מתחבר ל-NVR של Reolink לפי UID דרך שרתי Reolink (P2P / relay)
// ומגיש כל ערוץ כ-RTSP מקומי (127.0.0.1) ש-go2rtc מושך ממנו. שידור חי בלבד.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db } from './db.js';
import { decrypt } from './crypto.js';
import { DATA_DIR, NEOLINK_BIN, NEOLINK_PORT } from './config.js';
import { sleep } from './util.js';

const CONFIG_PATH = path.join(DATA_DIR, 'neolink.toml');
const MAX_LOG = 60;

export const UID_RE = /^[A-Za-z0-9]{8,32}$/;
export const MAX_CHANNEL = 32; // channel_id של Neolink: 0–31

export const cameraName = (deviceId, idx) => `d${deviceId}c${idx}`;
export const neolinkUrl = (deviceId, idx, quality) =>
  `rtsp://127.0.0.1:${NEOLINK_PORT}/${cameraName(deviceId, idx)}/${quality === 'main' ? 'main' : 'sub'}`;

/** "1,2" / "1-4" / "1, 3-5" → אינדקסים מבוססי 0 (כמו channel_id של Neolink). */
export function parseChannelList(text) {
  const out = new Set();
  for (const part of String(text ?? '').split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) throw new Error(`רשימת ערוצים לא תקינה: "${part}"`);
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > MAX_CHANNEL || a > b) throw new Error(`מספרי ערוצים חייבים להיות בין 1 ל-${MAX_CHANNEL}`);
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return [...out].sort((x, y) => x - y);
}

const tomlStr = (s) => JSON.stringify(String(s)); // מחרוזת JSON היא מחרוזת TOML בסיסית תקינה

export function cameraToml({ name, uid, username, password, channel, pauseOnIdle = true }) {
  const lines = [
    '[[cameras]]',
    `name = ${tomlStr(name)}`,
    `uid = ${tomlStr(uid)}`,
    `username = ${tomlStr(username)}`,
    `password = ${tomlStr(password)}`,
    `channel_id = ${Number(channel)}`,
    // relay כולל גם את השיטות הקודמות (local, remote, map)
    'discovery = "relay"',
    'stream = "both"',
  ];
  // בלי צופים – Neolink עוצר את הזרם מהמצלמה, וכך לא צורכים רוחב פס של ה-NVR כל הזמן
  if (pauseOnIdle) lines.push('', '[cameras.pause]', 'on_client = true');
  return lines.join('\n');
}

export function buildConfig(cameras, port = NEOLINK_PORT) {
  return [`bind = "127.0.0.1"\nbind_port = ${Number(port)}`, ...cameras.map(cameraToml)].join('\n\n') + '\n';
}

// ---------- דרישות: הקובץ של Neolink ו-GStreamer ----------

const isScript = () => /\.(c|m)?js$/i.test(NEOLINK_BIN); // לבדיקות: Neolink מדומה (בלי GStreamer)

function gstBinDir() {
  if (process.platform !== 'win32' || isScript()) return 'system';
  const roots = [
    process.env.GSTREAMER_1_0_ROOT_MSVC_X86_64,
    process.env.GSTREAMER_1_0_ROOT_X86_64,
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'gstreamer', '1.0', 'msvc_x86_64'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'gstreamer', '1.0', 'msvc_x86_64'),
    'C:\\gstreamer\\1.0\\msvc_x86_64',
  ];
  for (const r of roots) {
    if (r && fs.existsSync(path.join(r, 'bin', 'gstreamer-1.0-0.dll'))) return path.join(r, 'bin');
  }
  return null;
}

export function requirements() {
  const missing = [];
  if (!fs.existsSync(NEOLINK_BIN)) missing.push('Neolink לא מותקן – הרץ: scripts\\setup.ps1 -Neolink');
  const gst = gstBinDir();
  if (!gst) {
    missing.push('GStreamer לא מותקן – הרץ: scripts\\setup.ps1 -Neolink ובחר התקנה מלאה (Complete)');
  } else if (gst !== 'system' && !fs.existsSync(path.join(gst, 'gstrtspserver-1.0-0.dll'))) {
    missing.push('GStreamer מותקן חלקית (חסר rtsp-server) – התקן אותו מחדש ובחר התקנה מלאה (Complete)');
  }
  return { ok: !missing.length, missing, gst };
}

function spawnNeolink(args) {
  const { gst } = requirements();
  const env = { ...process.env };
  if (gst && gst !== 'system') {
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    env[key] = `${gst}${path.delimiter}${env[key] || ''}`;
  }
  const [cmd, argv] = isScript() ?[process.execPath, [NEOLINK_BIN, ...args]] : [NEOLINK_BIN, args];
  return spawn(cmd, argv, { cwd: path.dirname(NEOLINK_BIN), env, windowsHide: true });
}

const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const LOGIN_FAIL_RE = /Login credentials were not accepted|CameraLoginFail/i;
const LOGIN_FAIL_MSG = 'שם המשתמש או הסיסמה של ה-NVR שגויים';

/** מפצל פלט לשורות (גם כשהנתונים מגיעים בחתיכות). */
function lineReader(stream, onLine) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    buf += d;
    const parts = buf.split(/\r?\n/);
    buf = parts.pop();
    for (const p of parts) onLine(stripAnsi(p).trim());
  });
  stream.on('end', () => buf && onLine(stripAnsi(buf).trim()));
}

// ---------- התהליך הקבוע (שרת RTSP) ----------

let proc = null;
let stopping = false;
let currentConfig = null;
let restartTimer = null;
let restartDelay = 3000;
let startedAt = 0;
let fatal = null;
let lastError = null;
const cams = new Map(); // שם מצלמה → { connected, model, firmware, error, ts }
const log = [];

/** מעדכן את מצב המצלמות לפי שורת לוג של Neolink. */
export function handleLogLine(line, state = { cams, onFatal: (m) => { fatal = m; }, onError: (e) => { lastError = e; } }) {
  if (!line) return;
  const level = /\b(ERROR|WARN)\b/.exec(line)?.[1] || null;
  const m = /\b(d\d+c\d+): (.*)$/.exec(line);
  if (m) {
    const st = state.cams.get(m[1]) || { connected: false };
    const msg = m[2];
    const model = /^Model (.+)$/.exec(msg);
    const fw = /^Firmware Version (.+)$/.exec(msg);
    if (model) st.model = model[1];
    if (fw) st.firmware = fw[1];
    if (model || fw || /Avaliable at|Available at|Activating Client|Pausing Client|Camera time/.test(msg)) {
      st.connected = true;
      st.error = null;
    } else if (level === 'ERROR') {
      st.connected = false;
      st.error = msg;
    }
    st.ts = Date.now();
    state.cams.set(m[1], st);
  }
  if (LOGIN_FAIL_RE.test(line)) state.onFatal(LOGIN_FAIL_MSG);
  if (level) state.onError({ msg: line.replace(/^\[[^\]]*\]\s*/, ''), ts: Date.now() });
}

function desiredCameras() {
  const rows = db.prepare(`SELECT c.idx, d.id AS device_id, d.uid, d.username, d.password_enc
    FROM channels c JOIN devices d ON d.id = c.device_id
    WHERE d.type = 'reolink_uid' AND d.enabled = 1 AND c.enabled = 1 ORDER BY d.id, c.idx`).all();
  return rows.map((r) => ({
    name: cameraName(r.device_id, r.idx), uid: r.uid, username: r.username, password: decrypt(r.password_enc), channel: r.idx,
  }));
}

function launch() {
  restartTimer = null;
  if (stopping || !currentConfig) return;
  const req = requirements();
  if (!req.ok) {
    console.error(`neolink: cannot start – ${req.missing.length} requirement(s) missing (see Health page)`);
    return;
  }
  cams.clear();
  startedAt = Date.now();
  const p = spawnNeolink(['rtsp', `--config=${CONFIG_PATH}`]);
  proc = p;
  const onLine = (l) => {
    if (!l) return;
    log.push(l);
    if (log.length > MAX_LOG) log.shift();
    handleLogLine(l);
  };
  lineReader(p.stdout, onLine);
  lineReader(p.stderr, onLine);
  p.on('error', (e) => { lastError = { msg: e.message, ts: Date.now() }; });
  p.on('exit', (code) => {
    if (proc === p) proc = null;
    if (stopping || p.replaced) return;
    if (fatal) {
      // לא מנסים שוב עם סיסמה שגויה – זה עלול לנעול את המשתמש ב-NVR
      console.error('neolink: login rejected; not restarting until the device settings change');
      return;
    }
    restartDelay = Date.now() - startedAt > 60000 ? 3000 : Math.min(restartDelay * 2, 300000);
    console.error(`neolink exited (${code}), restarting in ${Math.round(restartDelay / 1000)}s`);
    restartTimer = setTimeout(launch, restartDelay);
  });
}

async function killCurrent() {
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  const p = proc;
  if (!p) return;
  p.replaced = true;
  proc = null;
  const exited = new Promise((resolve) => p.once('exit', resolve));
  p.kill();
  await Promise.race([exited, sleep(5000)]);
}

/** מסנכרן את Neolink לפי ה-DB: כותב הגדרות ומפעיל מחדש רק כשמשהו השתנה. */
export async function syncNeolink() {
  stopping = false;
  const cameras = desiredCameras();
  if (!cameras.length) {
    currentConfig = null;
    fatal = null;
    await killCurrent();
    fs.rmSync(CONFIG_PATH, { force: true });
    return;
  }
  const text = buildConfig(cameras);
  if (text === currentConfig && (proc || restartTimer || fatal)) return;
  await killCurrent();
  currentConfig = text;
  fatal = null;
  lastError = null;
  restartDelay = 3000;
  fs.writeFileSync(CONFIG_PATH, text, { mode: 0o600 });
  launch();
}

export function stopNeolink() {
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  proc?.kill();
}

export const cameraState = (deviceId, idx) => cams.get(cameraName(deviceId, idx)) || null;

export function neolinkStatus() {
  const req = requirements();
  return {
    needed: !!currentConfig,
    running: !!proc,
    ok: req.ok,
    missing: req.missing,
    fatal,
    lastError,
    log: log.slice(-20),
  };
}

// ---------- בדיקת חיבור (צילום תמונה אחת) ----------

function runOnce(args, timeoutMs) {
  return new Promise((resolve) => {
    const p = spawnNeolink(args);
    const lines = [];
    const onLine = (l) => l && lines.push(l);
    lineReader(p.stdout, onLine);
    lineReader(p.stderr, onLine);
    let timedOut = false;
    const t = setTimeout(() => { timedOut = true; p.kill(); }, timeoutMs);
    p.on('error', (e) => { lines.push(e.message); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code, timedOut, lines }); });
  });
}

const TEST_NAME = 'd0c0'; // תואם לתבנית השמות כדי שפענוח הלוג יעבוד

/** מתחבר לערוץ אחד לפי UID ומחזיר צילום JPEG, או זורק שגיאה בעברית. */
export async function testNeolink({ uid, username, password, channel }, timeoutMs = 60000) {
  const req = requirements();
  if (!req.ok) throw new Error(req.missing.join(' · '));
  const id = crypto.randomBytes(6).toString('hex');
  const cfgPath = path.join(DATA_DIR, `neolink-test-${id}.toml`);
  const outPath = path.join(DATA_DIR, `neolink-test-${id}.jpg`);
  const cam = { name: TEST_NAME, uid, username, password, channel, pauseOnIdle: false };
  fs.writeFileSync(cfgPath, buildConfig([cam]), { mode: 0o600 });
  try {
    let res = await runOnce(['image', `--config=${cfgPath}`, `--file-path=${outPath}`, TEST_NAME], timeoutMs);
    const connected = res.lines.some((l) => l.includes(`${TEST_NAME}: Model`) || l.includes(`${TEST_NAME}: Firmware`));
    if (!fs.existsSync(outPath) && connected && !res.timedOut) {
      // יש מכשירים בלי פקודת SNAP – מנסים מהזרם
      res = await runOnce(['image', `--config=${cfgPath}`, '--use-stream', `--file-path=${outPath}`, TEST_NAME], timeoutMs);
    }
    const state = { cams: new Map(), fatalMsg: null, onFatal(m) { this.fatalMsg = m; }, onError() {} };
    for (const l of res.lines) handleLogLine(l, state);
    if (state.fatalMsg) throw new Error(state.fatalMsg);
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      const info = state.cams.get(TEST_NAME) || {};
      return { jpeg: fs.readFileSync(outPath), model: info.model, firmware: info.firmware };
    }
    const lastErr = [...res.lines].reverse().find((l) => /\b(ERROR|WARN)\b|error/i.test(l));
    if (res.timedOut) throw new Error(`לא התקבלה תמונה תוך ${Math.round(timeoutMs / 1000)} שניות. בדוק את ה-UID ושה-NVR מחובר לאינטרנט.${lastErr ? ` (${lastErr})` : ''}`);
    throw new Error(lastErr ? `Neolink: ${lastErr}` : `Neolink הסתיים בלי תמונה (קוד ${res.code})`);
  } finally {
    fs.rmSync(cfgPath, { force: true });
    fs.rmSync(outPath, { force: true });
  }
}
