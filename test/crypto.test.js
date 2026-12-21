import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CV_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-test-'));
const { encrypt, decrypt, hashPassword, verifyPassword } = await import('../server/crypto.js');
const { isPrivateAddress, inQuietHours } = await import('../server/util.js');

test('encrypt/decrypt round trip, random IV', () => {
  const a = encrypt('סיסמה סודית 123');
  const b = encrypt('סיסמה סודית 123');
  assert.notEqual(a, b);
  assert.equal(decrypt(a), 'סיסמה סודית 123');
  assert.equal(encrypt(''), '');
  assert.equal(decrypt(''), '');
});

test('tampered ciphertext is rejected', () => {
  const buf = Buffer.from(encrypt('secret'), 'base64');
  buf[buf.length - 1] ^= 1;
  assert.throws(() => decrypt(buf.toString('base64')));
});

test('password hashing', () => {
  const h = hashPassword('correct horse');
  assert.ok(verifyPassword('correct horse', h));
  assert.ok(!verifyPassword('wrong', h));
  assert.ok(!verifyPassword('x', 'garbage'));
});

test('private address detection', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:192.168.1.5', '10.0.0.2', '172.20.1.1', '100.101.102.103']) assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['8.8.8.8', '::ffff:1.2.3.4', '172.32.0.1', '100.128.0.1']) assert.ok(!isPrivateAddress(ip), ip);
});

test('quiet hours across midnight', () => {
  const q = { enabled: true, start: '23:00', end: '06:00' };
  assert.ok(inQuietHours(q, new Date(2026, 0, 1, 23, 30)));
  assert.ok(inQuietHours(q, new Date(2026, 0, 1, 2, 0)));
  assert.ok(!inQuietHours(q, new Date(2026, 0, 1, 12, 0)));
  assert.ok(!inQuietHours({ ...q, enabled: false }, new Date(2026, 0, 1, 2, 0)));
  assert.ok(inQuietHours({ enabled: true, start: '13:00', end: '14:00' }, new Date(2026, 0, 1, 13, 30)));
});
