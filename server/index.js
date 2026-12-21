import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { PORT, CLIENT_DIST, ALLOW_PUBLIC } from './config.js';
import { HttpError, isPrivateAddress } from './util.js';
import { requireAuth, requireAdmin, userFromRequest, canSeeChannel } from './auth.js';
import { parseStreamName, closeAll } from './devices.js';
import { startGo2rtc, stopGo2rtc, proxyWebSocket, tempStreamInfo } from './go2rtc.js';
import { startEvents, stopEvents } from './events.js';
import { startHealth } from './health.js';
import { syncNeolink, stopNeolink } from './neolink.js';
import { startParking, stopParking } from './parking.js';
import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import viewRoutes from './routes/view.js';
import parkingRoutes from './routes/parking.js';

const app = express();
app.disable('x-powered-by');
app.set('etag', false);

// גישה מהרשת המקומית / Tailscale בלבד
app.use((req, res, next) => {
  if (ALLOW_PUBLIC || isPrivateAddress(req.socket.remoteAddress)) return next();
  res.status(403).send('Forbidden');
});

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '256kb' }));

// הגנת CSRF: בקשות שמשנות מצב חייבות להיות JSON (טפסים חוצי-אתרים לא יכולים לשלוח JSON)
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && req.headers['content-length'] !== '0' &&
      req.headers['content-type'] && !req.is('application/json')) {
    return res.status(415).json({ error: 'נדרש JSON' });
  }
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api/admin', requireAuth, requireAdmin, adminRoutes);
app.use('/api/parking', requireAuth, parkingRoutes);
app.use('/api', requireAuth, viewRoutes);
app.use('/api', (req, res) => res.status(404).json({ error: 'לא נמצא' }));

// הממשק הבנוי
if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST, { index: false, maxAge: '1h' }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
} else {
  app.get('/', (req, res) => res.send('הממשק עדיין לא נבנה. הרץ: npm run build'));
}

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err instanceof HttpError ? err.status : err.status || 500;
  if (status >= 500) console.error(req.method, req.originalUrl, err);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: status >= 500 && !(err instanceof HttpError) ? (err.message || 'שגיאת שרת') : err.message });
});

const server = http.createServer(app);

// WebSocket לשידור חי ולניגון: /api/live/ws?stream=c1_sub
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const reject = (code) => { socket.write(`HTTP/1.1 ${code} Error\r\n\r\n`); socket.destroy(); };
  if (!ALLOW_PUBLIC && !isPrivateAddress(req.socket.remoteAddress)) return reject(403);
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/api/live/ws') return reject(404);
  // הגנה מפני חיבור WebSocket מאתר זר
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return reject(403);
  const user = userFromRequest(req);
  if (!user) return reject(401);
  const stream = url.searchParams.get('stream') || '';
  const parsed = parseStreamName(stream);
  const temp = tempStreamInfo(stream);
  const allowed = parsed ? canSeeChannel(user, parsed.channelId) : temp ? temp.owner === user.id : false;
  if (!allowed) return reject(403);
  wss.handleUpgrade(req, socket, head, (ws) => proxyWebSocket(ws, stream));
});

async function main() {
  await syncNeolink().catch((e) => console.error('neolink:', e.message));
  await startGo2rtc();
  startEvents();
  startHealth();
  startParking();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Camera viewer running: http://localhost:${PORT}`);
  });
}

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  stopEvents();
  stopParking();
  stopGo2rtc();
  stopNeolink();
  await closeAll().catch(() => {});
  server.close();
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
