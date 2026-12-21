// פונקציות גאומטריה וייצוב מצב לזיהוי חניות. כל הקואורדינטות מנורמלות ל-[0..1].

/** שטח פוליגון (נוסחת השרוך). */
export function polygonArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/** חיתוך פוליגון עם מלבן (Sutherland–Hodgman). rect = {x1,y1,x2,y2} */
export function clipPolygonToRect(poly, rect) {
  const edges = [
    { inside: (p) => p[0] >= rect.x1, cut: (a, b) => lerpX(a, b, rect.x1) },
    { inside: (p) => p[0] <= rect.x2, cut: (a, b) => lerpX(a, b, rect.x2) },
    { inside: (p) => p[1] >= rect.y1, cut: (a, b) => lerpY(a, b, rect.y1) },
    { inside: (p) => p[1] <= rect.y2, cut: (a, b) => lerpY(a, b, rect.y2) },
  ];
  let out = poly;
  for (const e of edges) {
    if (!out.length) break;
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      if (e.inside(cur)) {
        if (!e.inside(prev)) out.push(e.cut(prev, cur));
        out.push(cur);
      } else if (e.inside(prev)) {
        out.push(e.cut(prev, cur));
      }
    }
  }
  return out;
}

function lerpX(a, b, x) {
  const t = (x - a[0]) / (b[0] - a[0]);
  return [x, a[1] + t * (b[1] - a[1])];
}
function lerpY(a, b, y) {
  const t = (y - a[1]) / (b[1] - a[1]);
  return [a[0] + t * (b[0] - a[0]), y];
}

/**
 * כמה רכב "יושב" בחניה: חפיפה בין החצי התחתון של מלבן הרכב (איפה שהגלגלים) לבין פוליגון החניה,
 * מחולקת בשטח הקטן מבין השניים – כך שגם אופנוע קטן בחניה גדולה נחשב.
 */
export function spotOverlap(poly, box) {
  const rect = { x1: box.x1, x2: box.x2, y1: box.y1 + (box.y2 - box.y1) / 2, y2: box.y2 };
  const rectArea = (rect.x2 - rect.x1) * (rect.y2 - rect.y1);
  const polyArea = polygonArea(poly);
  if (rectArea <= 0 || polyArea <= 0) return 0;
  const inter = polygonArea(clipPolygonToRect(poly, rect));
  return inter / Math.min(rectArea, polyArea);
}

/** החפיפה הגבוהה ביותר של רכב כלשהו עם החניה. */
export function bestOverlap(poly, boxes) {
  let best = 0;
  for (const b of boxes) best = Math.max(best, spotOverlap(poly, b));
  return best;
}

/**
 * ייצוב מצב: המצב משתנה רק אחרי שהערך החדש נשאר יציב stableMs.
 * update() מחזיר { changed, from, to } כשהמצב התחלף.
 */
export class StableState {
  constructor(stableMs) {
    this.stableMs = stableMs;
    this.state = null;
    this.candidate = null;
    this.since = 0;
  }

  update(value, now = Date.now()) {
    if (this.state === null) {
      this.state = value;
      return { changed: false, initial: true, to: value };
    }
    if (value === this.state) {
      this.candidate = null;
      return { changed: false };
    }
    if (this.candidate !== value) {
      this.candidate = value;
      this.since = now;
    }
    if (now - this.since >= this.stableMs) {
      const from = this.state;
      this.state = value;
      this.candidate = null;
      return { changed: true, from, to: value };
    }
    return { changed: false, pending: true };
  }
}

/** סינון חפיפות (Non-Maximum Suppression). boxes: [{x1,y1,x2,y2,score}] */
export function nms(boxes, iouThreshold = 0.45) {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const keep = [];
  for (const b of sorted) {
    if (keep.every((k) => iou(k, b) < iouThreshold)) keep.push(b);
  }
  return keep;
}

export function iou(a, b) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
  return union > 0 ? inter / union : 0;
}
