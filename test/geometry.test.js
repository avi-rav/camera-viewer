import test from 'node:test';
import assert from 'node:assert/strict';
import { polygonArea, clipPolygonToRect, spotOverlap, bestOverlap, StableState, nms, iou } from '../server/geometry.js';

const square = [[0.2, 0.2], [0.4, 0.2], [0.4, 0.4], [0.2, 0.4]];

test('polygonArea of a square', () => {
  assert.ok(Math.abs(polygonArea(square) - 0.04) < 1e-9);
});

test('clipPolygonToRect: half overlap', () => {
  const clipped = clipPolygonToRect(square, { x1: 0.3, y1: 0, x2: 1, y2: 1 });
  assert.ok(Math.abs(polygonArea(clipped) - 0.02) < 1e-9);
});

test('clipPolygonToRect: no overlap gives empty polygon', () => {
  assert.equal(clipPolygonToRect(square, { x1: 0.5, y1: 0.5, x2: 0.9, y2: 0.9 }).length, 0);
});

test('spotOverlap: car parked in the spot is ~1', () => {
  // רכב שהחצי התחתון שלו מכסה את החניה
  const car = { x1: 0.19, y1: 0.0, x2: 0.41, y2: 0.41 };
  assert.ok(spotOverlap(square, car) > 0.9);
});

test('spotOverlap: car in neighbouring spot overlaps little', () => {
  const car = { x1: 0.37, y1: 0.0, x2: 0.6, y2: 0.4 };
  assert.ok(spotOverlap(square, car) < 0.2);
});

test('spotOverlap: only the bottom half of the box counts', () => {
  // רכב שרק החלק העליון שלו מעל החניה (עומד בחניה שמאחור, מוסתר)
  const car = { x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.8 };
  assert.equal(spotOverlap(square, car), 0);
});

test('spotOverlap: small motorcycle in large spot counts (min-area normalisation)', () => {
  const big = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const moto = { x1: 0.4, y1: 0.4, x2: 0.5, y2: 0.6 };
  assert.ok(spotOverlap(big, moto) > 0.99);
});

test('bestOverlap takes the max', () => {
  assert.equal(bestOverlap(square, []), 0);
  const v = bestOverlap(square, [{ x1: 0.8, y1: 0.8, x2: 0.9, y2: 0.9 }, { x1: 0.19, y1: 0, x2: 0.41, y2: 0.41 }]);
  assert.ok(v > 0.9);
});

test('StableState: first value is initial, no change event', () => {
  const s = new StableState(30000);
  const r = s.update(true, 0);
  assert.equal(r.changed, false);
  assert.equal(r.initial, true);
  assert.equal(s.state, true);
});

test('StableState: change only after stable period', () => {
  const s = new StableState(30000);
  s.update(true, 0);
  assert.equal(s.update(false, 1000).changed, false);
  assert.equal(s.update(false, 20000).changed, false);
  const r = s.update(false, 31000);
  assert.deepEqual([r.changed, r.from, r.to], [true, true, false]);
  assert.equal(s.state, false);
});

test('StableState: flicker resets the timer', () => {
  const s = new StableState(30000);
  s.update(true, 0);
  s.update(false, 1000);
  s.update(true, 15000); // רכב חזר
  assert.equal(s.update(false, 32000).changed, false); // טיימר התחיל מחדש ב-32000
  assert.equal(s.update(false, 62001).changed, true);
});

test('nms removes overlapping lower-score boxes', () => {
  const a = { x1: 0, y1: 0, x2: 1, y2: 1, score: 0.9 };
  const b = { x1: 0.05, y1: 0.05, x2: 1, y2: 1, score: 0.8 };
  const c = { x1: 2, y1: 2, x2: 3, y2: 3, score: 0.7 };
  const kept = nms([b, c, a]);
  assert.deepEqual(kept, [a, c]);
  assert.ok(iou(a, b) > 0.8);
});
