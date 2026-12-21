import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export const db = new DatabaseSync(process.env.CV_DB || path.join(DATA_DIR, 'camera-viewer.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const DEVICE_COLUMNS = 'id, name, type, host, http_port, https, rtsp_port, onvif_port, username, password_enc, live_protocol, enabled, created_at';

function devicesTable(name) {
  return `CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('reolink','onvif','rtsp','reolink_uid')),
  host TEXT NOT NULL DEFAULT '',
  http_port INTEGER,
  https INTEGER NOT NULL DEFAULT 0,
  rtsp_port INTEGER,
  onvif_port INTEGER,
  username TEXT NOT NULL DEFAULT '',
  password_enc TEXT NOT NULL DEFAULT '',
  live_protocol TEXT NOT NULL DEFAULT 'rtsp',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  uid TEXT NOT NULL DEFAULT ''
);`;
}

// שדרוג DB קיים: SQLite לא מאפשר לשנות CHECK, לכן בונים את טבלת המכשירים מחדש (הערוצים נשמרים)
const existingDevices = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'devices'").get();
if (existingDevices && !existingDevices.sql.includes('reolink_uid')) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(devicesTable('devices_new'));
    db.exec(`INSERT INTO devices_new(${DEVICE_COLUMNS}) SELECT ${DEVICE_COLUMNS} FROM devices`);
    db.exec('DROP TABLE devices');
    db.exec('ALTER TABLE devices_new RENAME TO devices');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','viewer')),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
${devicesTable('devices')}
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  name TEXT NOT NULL,
  main_url_enc TEXT NOT NULL DEFAULT '',
  sub_url_enc TEXT NOT NULL DEFAULT '',
  onvif_main TEXT,
  onvif_sub TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  motion_alerts INTEGER NOT NULL DEFAULT 0,
  ptz INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  UNIQUE (device_id, idx)
);
CREATE TABLE IF NOT EXISTS user_channels (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, channel_id)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  channel_id INTEGER REFERENCES channels(id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  ts INTEGER NOT NULL,
  end_ts INTEGER,
  snapshot TEXT,
  details TEXT
);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS events_ch_ts ON events(channel_id, ts);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS parking_spots (
  id INTEGER PRIMARY KEY,
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  polygon TEXT NOT NULL,
  notify INTEGER NOT NULL DEFAULT 1,
  threshold REAL,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS parking_log (
  id INTEGER PRIMARY KEY,
  spot_id INTEGER NOT NULL REFERENCES parking_spots(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  occupied INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS parking_log_ts ON parking_log(ts);
`);

export const DEFAULT_SETTINGS = {
  telegram: { enabled: false, botTokenEnc: '', chatId: '' },
  quietHours: { enabled: false, start: '23:00', end: '06:00' },
  motion: { pollSec: 3, cooldownSec: 60, types: ['motion', 'people', 'vehicle', 'animal'] },
  parking: { enabled: true, intervalSec: 6, stableSec: 30, threshold: 0.4, confidence: 0.35, cooldownSec: 60 },
  retention: { eventsDays: 30 },
};

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  const def = DEFAULT_SETTINGS[key];
  if (!row) return structuredClone(def);
  const val = JSON.parse(row.value);
  return def && typeof def === 'object' && !Array.isArray(def) ? { ...def, ...val } : val;
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

/** הרצת פונקציה בתוך טרנזקציה. */
export function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
