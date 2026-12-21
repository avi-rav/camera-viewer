import { Router } from 'express';
import { db } from '../db.js';
import { HttpError } from '../util.js';
import { createUser, login, logout, requireAuth, setPassword, startSession, userCount, userFromRequest } from '../auth.js';
import { verifyPassword } from '../crypto.js';

const r = Router();

r.get('/state', (req, res) => {
  res.json({ needsSetup: userCount() === 0, user: userFromRequest(req) });
});

// יצירת מנהל ראשון – רק כשאין אף משתמש
r.post('/setup', (req, res) => {
  if (userCount() > 0) throw new HttpError(403, 'ההגדרה הראשונית כבר בוצעה');
  const { username, password } = req.body || {};
  const id = createUser(username, password, 'admin');
  startSession(res, id);
  res.json({ user: { id, username, role: 'admin' } });
});

r.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  res.json({ user: login(req, res, username, password) });
});

r.post('/logout', (req, res) => {
  logout(req, res);
  res.json({ ok: true });
});

r.post('/password', requireAuth, (req, res) => {
  const { current, password } = req.body || {};
  const row = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(String(current || ''), row.pass_hash)) throw new HttpError(400, 'הסיסמה הנוכחית שגויה');
  setPassword(req.user.id, password);
  startSession(res, req.user.id);
  res.json({ ok: true });
});

export default r;
