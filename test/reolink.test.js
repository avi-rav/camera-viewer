import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchFiles, parseSearchDays, locateFile, parseDetectionState, parseHdd, fromReolinkTime, toReolinkTime, ReolinkClient } from '../server/adapters/reolink.js';

const t = (h, m, s = 0) => ({ year: 2026, mon: 12, day: 20, hour: h, min: m, sec: s });

// תשובות לדוגמה במבנה של Reolink API
const searchResponse = [
  { cmd: 'Search', code: 0, value: { SearchResult: { channel: 0, File: [
    { StartTime: t(10, 0), EndTime: t(10, 15), name: 'Mp4Record/2026-12-20/RecM01_20261220_100000_101500_6D28808_2A3F1C0.mp4', size: 44302784, type: 'main', frameRate: 25 },
    { StartTime: t(8, 0), EndTime: t(8, 5), name: 'Mp4Record/2026-12-20/RecM01_20261220_080000_080500_6D28808_1.mp4', size: 1000, type: 'main' },
  ] } } },
  // חלון שני מחזיר שוב את אותו קובץ (חפיפה) + קובץ חדש
  { cmd: 'Search', code: 0, value: { SearchResult: { channel: 0, File: [
    { StartTime: t(10, 0), EndTime: t(10, 15), name: 'Mp4Record/2026-12-20/RecM01_20261220_100000_101500_6D28808_2A3F1C0.mp4', size: 44302784, type: 'main' },
    { StartTime: t(14, 30), EndTime: t(14, 40), name: 'Mp4Record/2026-12-20/RecM01_20261220_143000_144000_6D28808_2.mp4', size: 2000, type: 'main' },
  ] } } },
];

test('time conversion round trip', () => {
  const d = new Date(2026, 11, 20, 10, 5, 7);
  assert.equal(fromReolinkTime(toReolinkTime(d)), d.getTime());
});

test('parseSearchFiles dedupes and sorts', () => {
  const files = parseSearchFiles(searchResponse);
  assert.equal(files.length, 3);
  assert.deepEqual(files.map((f) => new Date(f.start).getHours()), [8, 10, 14]);
  assert.equal(files[1].end - files[1].start, 15 * 60000);
});

test('parseSearchDays reads the month table', () => {
  const res = [{ cmd: 'Search', code: 0, value: { SearchResult: { Status: [
    { mon: 12, table: '0000000000000000011001100000000', year: 2026 },
    { mon: 11, table: '1111111111111111111111111111111', year: 2026 },
  ] } } }];
  assert.deepEqual(parseSearchDays(res, 2026, 12), [18, 19, 22, 23]);
});

test('locateFile finds file and offset, or the next file in a gap', () => {
  const files = parseSearchFiles(searchResponse);
  const ts = new Date(2026, 11, 20, 10, 7, 30).getTime();
  const r = locateFile(files, ts);
  assert.equal(r.file.name.includes('100000'), true);
  assert.equal(r.offset, 450);
  const gap = locateFile(files, new Date(2026, 11, 20, 12, 0).getTime());
  assert.equal(gap.file.name.includes('143000'), true);
  assert.equal(gap.offset, 0);
  assert.equal(locateFile(files, new Date(2026, 11, 20, 23, 0).getTime()), null);
});

test('parseDetectionState maps motion and AI types', () => {
  const md = { cmd: 'GetMdState', code: 0, value: { state: 1 } };
  const ai = { cmd: 'GetAiState', code: 0, value: {
    channel: 0, dog_cat: { alarm_state: 0, support: 1 }, face: { alarm_state: 0, support: 0 },
    people: { alarm_state: 1, support: 1 }, vehicle: { alarm_state: 0, support: 1 },
  } };
  assert.deepEqual(parseDetectionState(md, ai), { motion: true, people: true, vehicle: false, animal: false });
  assert.deepEqual(parseDetectionState({ value: { state: 0 } }, { code: 1 }), { motion: false });
});

test('parseHdd computes used percent', () => {
  const res = { value: { HddInfo: [{ capacity: 1907720, format: 1, mount: 1, number: 0, size: 381544, storageType: 1 }] } };
  const [h] = parseHdd(res);
  assert.equal(h.usedPercent, 80);
  assert.equal(h.type, 'HDD');
  assert.equal(h.mounted, true);
  assert.equal(h.capacityGB, 1863);
});

test('live and playback URLs encode credentials', () => {
  const c = new ReolinkClient({ host: '192.168.1.50', username: 'site', password: 'p@ss:w/rd', rtspPort: 554 });
  assert.equal(c.liveUrl(0, 'sub'), 'rtsp://site:p%40ss%3Aw%2Frd@192.168.1.50:554/Preview_01_sub');
  assert.equal(c.liveUrl(11, 'main'), 'rtsp://site:p%40ss%3Aw%2Frd@192.168.1.50:554/Preview_12_main');
  assert.match(c.liveUrl(1, 'main', 'flv'), /^http:\/\/192\.168\.1\.50:80\/flv\?port=1935&app=bcs&stream=channel1_main\.bcs&user=site&password=p%40ss%3Aw%2Frd$/);
  const pb = c.playbackUrl(2, 'Mp4Record/2026-12-20/RecM03_x.mp4', 125.7, 'main');
  assert.match(pb, /stream=playback\.bcs&channel=2&type=0&start=Mp4Record%2F2026-12-20%2FRecM03_x\.mp4&seek=125&/);
});
