import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import { DATA_DIR, GO2RTC_BIN, FFMPEG_BIN, GO2RTC_API_PORT, GO2RTC_WEBRTC_PORT, GO2RTC_URL } from './config.js';
import { desiredStreams } from './devices.js';
import { sleep } from './util.js';

const CONFIG_PATH = path.join(DATA_DIR, 'go2rtc.yaml');
const yamlStr = (s) => JSON.stringify(String(s)); // מחרוזת JSON היא מחרוזת YAML תקינה

let proc = null;
let stopping = false;
let pushed = {}; // name → src שנשלח ל-go2rtc
const temp = new Map(); // זרמים זמניים (ניגון): name → { src, owner, channelId, expires, viewers }

function writeConfig(streams) {
  const lines = [
    'api:', `  listen: ${yamlStr(`127.0.0.1:${GO2RTC_API_PORT}`)}`,
    'rtsp:', '  listen: ""',
    'srtp:', '  listen: ""',
    'webrtc:', `  listen: ${yamlStr(`:${GO2RTC_WEBRTC_PORT}`)}`,
    'ffmpeg:', `  bin: ${yamlStr(FFMPEG_BIN.replaceAll('\\', '/'))}`,
    'log:', '  level: warn',
    'streams:',
  ];
  // תמיד בסגנון בלוק (גם כשריק): go2rtc מוסיף זרמים לקובץ דרך ה-API ולא מסתדר עם "{}"
  for (const [name, src] of Object.entries(streams)) lines.push(`  ${name}: ${yamlStr(src)}`);
  fs.writeFileSync(CONFIG_PATH, lines.join('\n') + '\n', { mode: 0o600 });
}

export async function startGo2rtc() {
  if (!fs.existsSync(GO2RTC_BIN)) {
    console.error(`go2rtc not found at ${GO2RTC_BIN}. Run scripts\\setup.ps1`);
    return;
  }
  stopping = false;
  pushed = desiredStreams();
  writeConfig(pushed);
  proc = spawn(GO2RTC_BIN, ['-config', CONFIG_PATH], { cwd: DATA_DIR, windowsHide: true });
  proc.stdout.on('data', (d) => process.stdout.write(`[go2rtc] ${d}`));
  proc.stderr.on('data', (d) => process.stderr.write(`[go2rtc] ${d}`));
  proc.on('exit', async (code) => {
    proc = null;
    if (stopping) return;
    console.error(`go2rtc exited (${code}), restarting in 3s`);
    await sleep(3000);
    if (!stopping) {
      await startGo2rtc();
      for (const [name, t] of temp) await putStream(name, t.src).catch(() => {});
    }
  });
  for (let i = 0; i < 50; i++) {
    if (await isUp()) return;
    await sleep(200);
  }
  console.error('go2rtc did not start in time');
}

export function stopGo2rtc() {
  stopping = true;
  proc?.kill();
}

async function isUp() {
  try { return (await fetch(`${GO2RTC_URL}/api`)).ok; } catch { return false; }
}

async function putStream(name, src) {
  const r = await fetch(`${GO2RTC_URL}/api/streams?name=${encodeURIComponent(name)}&src=${encodeURIComponent(src)}`, { method: 'PUT' });
  if (!r.ok) throw new Error(`go2rtc PUT ${name}: ${r.status} ${await r.text()}`);
}

async function deleteStream(name) {
  await fetch(`${GO2RTC_URL}/api/streams?src=${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => {});
}

/** מסנכרן את רשימת הזרמים ב-go2rtc לפי ה-DB (אחרי שינוי בדף הניהול). */
export async function syncStreams() {
  const want = desiredStreams();
  for (const [name, src] of Object.entries(want)) {
    if (pushed[name] !== src) {
      if (pushed[name]) await deleteStream(name);
      await putStream(name, src).catch((e) => console.error(e.message));
    }
  }
  for (const name of Object.keys(pushed)) if (!(name in want)) await deleteStream(name);
  pushed = want;
}

/** סטטוס הזרמים: האם יש מקור פעיל וכמה צופים. */
export async function streamsStatus() {
  try {
    const r = await fetch(`${GO2RTC_URL}/api/streams`);
    const data = await r.json();
    const out = {};
    for (const [name, s] of Object.entries(data || {})) {
      out[name] = {
        active: (s.producers || []).some((p) => p.state === 'start' || p.medias || p.receivers?.length || p.recv),
        consumers: (s.consumers || []).length,
      };
    }
    return out;
  } catch {
    return null;
  }
}

/** צילום JPEG מזרם דרך go2rtc. */
export async function frameJpeg(name) {
  const r = await fetch(`${GO2RTC_URL}/api/frame.jpeg?src=${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`לא ניתן לקבל תמונה מהזרם (${r.status})`);
  return Buffer.from(await r.arrayBuffer());
}

export const isRunning = () => !!proc;

// ---------- זרמים זמניים (ניגון הקלטות) ----------

const TEMP_TTL = 3 * 60 * 1000;

export async function addTempStream(name, src, owner, channelId) {
  await putStream(name, src);
  temp.set(name, { src, owner, channelId, expires: Date.now() + TEMP_TTL, viewers: 0 });
}

export async function removeTempStream(name) {
  if (!temp.has(name)) return;
  temp.delete(name);
  await deleteStream(name);
}

export const tempStreamInfo = (name) => temp.get(name);

setInterval(() => {
  const now = Date.now();
  for (const [name, t] of temp) {
    if (t.viewers > 0) t.expires = now + TEMP_TTL;
    else if (t.expires < now) removeTempStream(name);
  }
}, 30000).unref();

// ---------- Proxy ל-WebSocket של go2rtc ----------

/** מחבר WebSocket של הדפדפן ל-go2rtc (אחרי בדיקת הרשאות שנעשתה קודם). */
export function proxyWebSocket(clientWs, streamName) {
  const t = temp.get(streamName);
  if (t) t.viewers += 1;
  const upstream = new WebSocket(`ws://127.0.0.1:${GO2RTC_API_PORT}/api/ws?src=${encodeURIComponent(streamName)}`);
  const queue = [];
  upstream.on('open', () => { for (const [d, b] of queue) upstream.send(d, { binary: b }); queue.length = 0; });
  upstream.on('message', (data, isBinary) => { if (clientWs.readyState === WebSocket.OPEN) clientWs.send(data, { binary: isBinary }); });
  clientWs.on('message', (data, isBinary) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
    else queue.push([data, isBinary]);
  });
  const close = () => {
    if (clientWs.readyState <= WebSocket.OPEN) clientWs.close();
    if (upstream.readyState <= WebSocket.OPEN) upstream.close();
  };
  let done = false;
  const onEnd = () => {
    if (done) return;
    done = true;
    if (t) { t.viewers = Math.max(0, t.viewers - 1); t.expires = Date.now() + 15000; }
    close();
  };
  upstream.on('close', onEnd);
  upstream.on('error', onEnd);
  clientWs.on('close', onEnd);
  clientWs.on('error', onEnd);
}
