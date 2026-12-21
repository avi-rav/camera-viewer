import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-neo-'));
process.env.CV_DATA_DIR = dir;

// DB ישן (לפני סוג reolink_uid) – לבדיקת השדרוג
const old = new DatabaseSync(path.join(dir, 'camera-viewer.db'));
old.exec(`PRAGMA foreign_keys = ON;
CREATE TABLE devices (id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('reolink','onvif','rtsp')),
  host TEXT NOT NULL DEFAULT '', http_port INTEGER, https INTEGER NOT NULL DEFAULT 0, rtsp_port INTEGER, onvif_port INTEGER,
  username TEXT NOT NULL DEFAULT '', password_enc TEXT NOT NULL DEFAULT '', live_protocol TEXT NOT NULL DEFAULT 'rtsp',
  enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE channels (id INTEGER PRIMARY KEY, device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE, idx INTEGER NOT NULL,
  name TEXT NOT NULL, main_url_enc TEXT NOT NULL DEFAULT '', sub_url_enc TEXT NOT NULL DEFAULT '', onvif_main TEXT, onvif_sub TEXT,
  enabled INTEGER NOT NULL DEFAULT 1, motion_alerts INTEGER NOT NULL DEFAULT 0, ptz INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0,
  UNIQUE (device_id, idx));
INSERT INTO devices(id, name, type, host, created_at) VALUES (1, 'nvr', 'reolink', '10.0.0.5', 1);
INSERT INTO channels(device_id, idx, name) VALUES (1, 0, 'shaar');`);
old.close();

const { db } = await import('../server/db.js');
const { parseChannelList, buildConfig, cameraToml, handleLogLine, neolinkUrl, UID_RE } = await import('../server/neolink.js');

test('DB upgrade keeps devices and channels and allows reolink_uid', () => {
  assert.equal(db.prepare('SELECT host FROM devices WHERE id = 1').get().host, '10.0.0.5');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM channels').get().n, 1);
  db.prepare("INSERT INTO devices(name, type, uid, created_at) VALUES ('uid', 'reolink_uid', 'ABC123DEF4567890', 2)").run();
  db.prepare('DELETE FROM devices WHERE id = 1').run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM channels').get().n, 0, 'foreign key cascade still works');
});

test('parseChannelList: 1-based input to 0-based ids', () => {
  assert.deepEqual(parseChannelList('1,2'), [0, 1]);
  assert.deepEqual(parseChannelList(' 3-5, 1 '), [0, 2, 3, 4]);
  assert.deepEqual(parseChannelList('2 2'), [1]);
  assert.throws(() => parseChannelList('0'));
  assert.throws(() => parseChannelList('33'));
  assert.throws(() => parseChannelList('a'));
});

test('UID format', () => {
  assert.ok(UID_RE.test('95270000ABCD12EF'));
  assert.ok(!UID_RE.test('9527 0007'));
  assert.ok(!UID_RE.test('x"; rm'));
});

test('TOML config escapes values and binds to localhost', () => {
  const text = buildConfig([{ name: 'd1c0', uid: 'ABC', username: 'admin', password: 'p"a\\ss\nx', channel: 1 }], 8554);
  assert.match(text, /^bind = "127\.0\.0\.1"\nbind_port = 8554\n/);
  assert.match(text, /password = "p\\"a\\\\ss\\nx"/);
  assert.match(text, /channel_id = 1\n/);
  assert.match(text, /\[cameras\.pause\]\non_client = true/);
  assert.doesNotMatch(cameraToml({ name: 't', uid: 'A', username: 'u', password: 'p', channel: 0, pauseOnIdle: false }), /pause/);
  assert.equal(neolinkUrl(3, 1, 'sub'), 'rtsp://127.0.0.1:8554/d3c1/sub');
});

test('log parsing: connected, model, login failure', () => {
  const cams = new Map();
  let fatal = null;
  const errors = [];
  const st = { cams, onFatal: (m) => { fatal = m; }, onError: (e) => errors.push(e) };
  handleLogLine('[2023-09-25T10:00:00Z INFO  neolink::common::neocam] d1c0: Model RLN16-410', st);
  handleLogLine('[2023-09-25T10:00:00Z INFO  neolink::common::neocam] d1c0: Firmware Version v3.3.0', st);
  assert.deepEqual({ ...cams.get('d1c0'), ts: 0 }, { connected: true, model: 'RLN16-410', firmware: 'v3.3.0', error: null, ts: 0 });
  handleLogLine('[2023-09-25T10:00:01Z INFO  neolink::rtsp] d1c1: Avaliable at /d1c1/sub, /d1c1/Sub', st);
  assert.equal(cams.get('d1c1').connected, true);
  handleLogLine('[2023-09-25T10:00:02Z ERROR neolink::common::camthread] Login credentials were not accepted', st);
  assert.ok(fatal);
  assert.equal(errors.length, 1);
});
