import { db } from './db.js';
import { HttpError, parseCookies } from './util.js';
import { randomToken, hashPassword, verifyPassword } from './crypto.js';

const COOKIE = 'cv_sid';
const SESSION_DAYS = 30;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const failures = new Map(); // ip → { count, until }

export const userCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;

export function createUser(username, password, role = 'viewer') {
  username = String(username || '').trim();
  if (!/^[\p{L}\p{N}_.\-]{2,32}$/u.test(username)) throw new HttpError(400, 'שם משתמש לא תקין (2–32 תווים: אותיות, ספרות, _ . -)');
  if (String(password || '').length < 8) throw new HttpError(400, 'הסיסמה חייבת להכיל לפחות 8 תווים');
  if (!['admin', 'viewer'].includes(role)) throw new HttpError(400, 'תפקיד לא תקין');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'שם המשתמש כבר קיים');
  const r = db.prepare('INSERT INTO users(username, pass_hash, role, created_at) VALUES (?,?,?,?)')
    .run(username, hashPassword(password), role, Date.now());
  return Number(r.lastInsertRowid);
}

export function setPassword(userId, password) {
  if (String(password || '').length < 8) throw new HttpError(400, 'הסיסמה חייבת להכיל לפחות 8 תווים');
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(hashPassword(password), userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

function checkLock(ip) {
  const f = failures.get(ip);
  if (f && f.until > Date.now()) {
    const min = Math.ceil((f.until - Date.now()) / 60000);
    throw new HttpError(429, `יותר מדי ניסיונות כושלים. נסה שוב בעוד ${min} דקות`);
  }
}

function recordFailure(ip) {
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= MAX_FAILS) { f.until = Date.now() + LOCK_MS; f.count = 0; }
  failures.set(ip, f);
}

export function login(req, res, username, password) {
  const ip = req.socket.remoteAddress;
  checkLock(ip);
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim());
  if (!user || !verifyPassword(String(password || ''), user.pass_hash)) {
    recordFailure(ip);
    throw new HttpError(401, 'שם משתמש או סיסמה שגויים');
  }
  failures.delete(ip);
  startSession(res, user.id);
  return publicUser(user);
}

export function startSession(res, userId) {
  const sid = randomToken();
  const expires = Date.now() + SESSION_DAYS * 86400000;
  db.prepare('INSERT INTO sessions(id, user_id, expires) VALUES (?,?,?)').run(sid, userId, expires);
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  res.setHeader('Set-Cookie', `${COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
}

export function logout(req, res) {
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  if (sid) db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

export const publicUser = (u) => u && { id: u.id, username: u.username, role: u.role };

/** מחזיר את המשתמש המחובר לפי ה-cookie (גם לבקשות WebSocket). */
export function userFromRequest(req) {
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  if (!sid) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.expires > ?`).get(sid, Date.now());
  return row ? publicUser(row) : null;
}

export function requireAuth(req, res, next) {
  const user = userFromRequest(req);
  if (!user) return res.status(401).json({ error: 'נדרשת התחברות' });
  req.user = user;
  next();
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'אין הרשאה' });
  next();
}

/** מזהי הערוצים שהמשתמש רשאי לראות. */
export function allowedChannelIds(user) {
  if (!user) return new Set();
  const rows = user.role === 'admin'
    ? db.prepare('SELECT id FROM channels').all()
    : db.prepare('SELECT channel_id AS id FROM user_channels WHERE user_id = ?').all(user.id);
  return new Set(rows.map((r) => r.id));
}

export function canSeeChannel(user, channelId) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return !!db.prepare('SELECT 1 FROM user_channels WHERE user_id = ? AND channel_id = ?').get(user.id, channelId);
}

export function assertChannel(user, channelId) {
  if (!canSeeChannel(user, channelId)) throw new HttpError(403, 'אין הרשאה למצלמה זו');
}
