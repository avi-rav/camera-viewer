import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detectVehicles } from '../server/detector.js';

const fixture = new URL('./fixtures/bus.jpg', import.meta.url);

test('detector finds the bus in the sample image', { skip: !fs.existsSync(fixture) && 'no fixture' }, async () => {
  const r = await detectVehicles(fs.readFileSync(fixture), 0.35);
  assert.equal(r.width, 810);
  assert.equal(r.height, 1080);
  const bus = r.boxes.find((b) => b.label === 'bus');
  assert.ok(bus, 'bus detected');
  assert.ok(bus.score > 0.8);
  // הקואורדינטות מנורמלות ובתוך התמונה
  assert.ok(bus.x1 >= 0 && bus.x2 <= 1 && bus.y1 >= 0 && bus.y2 <= 1 && bus.x2 > bus.x1 && bus.y2 > bus.y1);
  assert.ok(bus.y1 > 0.1 && bus.y2 < 0.8);
});
