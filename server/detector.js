import fs from 'node:fs';
import * as ort from 'onnxruntime-node';
import sharp from 'sharp';
import { MODEL_PATH } from './config.js';
import { nms } from './geometry.js';

const SIZE = 640;
// מחלקות COCO של כלי רכב
export const VEHICLE_CLASSES = { 2: 'car', 3: 'motorcycle', 5: 'bus', 7: 'truck' };

let session = null;
let inputType = 'float32';
let busy = Promise.resolve();

// המודל עובד ב-float16. השכבה המקורית של onnxruntime-node לא מקבלת Float16Array,
// ולכן מעבירים את הביטים כ-Uint16Array. כדי ש-onnxruntime ימפה float16 ל-Uint16Array,
// מסתירים את Float16Array בזמן יצירת ה-Tensor הראשון (המיפוי נקבע פעם אחת).
const F16 = globalThis.Float16Array;
let f16MappingFixed = false;
function makeTensor(type, data, dims) {
  if (type !== 'float16') return new ort.Tensor(type, data, dims);
  const bits = new Uint16Array(data.buffer, data.byteOffset, data.length);
  if (f16MappingFixed) return new ort.Tensor(type, bits, dims);
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'Float16Array');
  delete globalThis.Float16Array;
  try {
    return new ort.Tensor(type, bits, dims);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'Float16Array', saved);
    f16MappingFixed = true;
  }
}

/** ממיר פלט float16 (ביטים ב-Uint16Array) למערך מספרים. */
function toFloatArray(tensor) {
  if (tensor.type === 'float16' && tensor.data instanceof Uint16Array) {
    return new F16(tensor.data.buffer, tensor.data.byteOffset, tensor.data.length);
  }
  return tensor.data;
}

export const modelAvailable = () => fs.existsSync(MODEL_PATH);

async function getSession() {
  if (session) return session;
  if (!modelAvailable()) throw new Error('קובץ המודל לא נמצא. הרץ את scripts\\setup.ps1');
  session = await ort.InferenceSession.create(MODEL_PATH, { intraOpNumThreads: 2, graphOptimizationLevel: 'all' });
  const meta = session.inputMetadata?.[0];
  inputType = meta?.type || 'float32';
  return session;
}

/**
 * זיהוי כלי רכב בתמונת JPEG.
 * @returns {{ width:number, height:number, boxes: {x1,y1,x2,y2,score,label}[] }} קואורדינטות מנורמלות 0..1
 */
export function detectVehicles(jpeg, minScore = 0.35) {
  // הרצה אחת בכל פעם, כדי לא להעמיס על המעבד
  const run = busy.then(() => detect(jpeg, minScore));
  busy = run.catch(() => {});
  return run;
}

async function detect(jpeg, minScore) {
  const s = await getSession();
  const img = sharp(jpeg).removeAlpha();
  const { width, height } = await img.metadata();
  // letterbox: שינוי גודל עם שמירת יחס ומילוי אפור
  const scale = Math.min(SIZE / width, SIZE / height);
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  const padX = Math.floor((SIZE - w) / 2);
  const padY = Math.floor((SIZE - h) / 2);
  const raw = await img
    .resize(w, h, { kernel: 'linear' })
    .extend({ top: padY, bottom: SIZE - h - padY, left: padX, right: SIZE - w - padX, background: { r: 114, g: 114, b: 114 } })
    .raw()
    .toBuffer();

  const plane = SIZE * SIZE;
  const Arr = inputType === 'float16' ? F16 : Float32Array;
  if (!Arr) throw new Error('גרסת Node אינה תומכת ב-Float16Array (נדרש Node 24 ומעלה)');
  const data = new Arr(3 * plane);
  for (let i = 0; i < plane; i++) {
    data[i] = raw[i * 3] / 255;
    data[plane + i] = raw[i * 3 + 1] / 255;
    data[2 * plane + i] = raw[i * 3 + 2] / 255;
  }
  const tensor = makeTensor(inputType, data, [1, 3, SIZE, SIZE]);
  const result = await s.run({ [s.inputNames[0]]: tensor });
  const out = result[s.outputNames[0]];
  const [, channels, count] = out.dims; // [1, 84, 8400]
  const o = toFloatArray(out);

  const boxes = [];
  for (let i = 0; i < count; i++) {
    let best = 0;
    let cls = -1;
    for (const c of Object.keys(VEHICLE_CLASSES)) {
      const score = Number(o[(4 + Number(c)) * count + i]);
      if (score > best) { best = score; cls = Number(c); }
    }
    if (best < minScore || channels < 8) continue;
    const cx = Number(o[i]);
    const cy = Number(o[count + i]);
    const bw = Number(o[2 * count + i]);
    const bh = Number(o[3 * count + i]);
    const toX = (v) => Math.min(1, Math.max(0, (v - padX) / scale / width));
    const toY = (v) => Math.min(1, Math.max(0, (v - padY) / scale / height));
    boxes.push({ x1: toX(cx - bw / 2), y1: toY(cy - bh / 2), x2: toX(cx + bw / 2), y2: toY(cy + bh / 2), score: best, label: VEHICLE_CLASSES[cls] });
  }
  return { width, height, boxes: nms(boxes) };
}
