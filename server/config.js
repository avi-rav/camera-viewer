import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.CV_DATA_DIR || path.join(ROOT, 'data');
export const SNAP_DIR = path.join(DATA_DIR, 'snapshots');
export const CLIP_DIR = path.join(DATA_DIR, 'clips');
export const BIN_DIR = path.join(ROOT, 'bin');
export const MODEL_PATH = path.join(ROOT, 'models', 'yolo11n.onnx');
export const CLIENT_DIST = path.join(ROOT, 'client', 'dist');

export const GO2RTC_BIN = path.join(BIN_DIR, 'go2rtc.exe');
export const FFMPEG_BIN = path.join(BIN_DIR, 'ffmpeg.exe');
export const GO2RTC_API_PORT = Number(process.env.CV_GO2RTC_PORT || 1984);
export const GO2RTC_WEBRTC_PORT = Number(process.env.CV_WEBRTC_PORT || 8555);
export const GO2RTC_URL = `http://127.0.0.1:${GO2RTC_API_PORT}`;

// Neolink (ניסיוני): חיבור למכשירי Reolink לפי UID דרך שרתי Reolink, ומעביר הלאה כ-RTSP מקומי
export const NEOLINK_BIN = process.env.CV_NEOLINK_BIN || path.join(BIN_DIR, 'neolink', process.platform === 'win32' ? 'neolink.exe' : 'neolink');
export const NEOLINK_PORT = Number(process.env.CV_NEOLINK_PORT || 8554);

export const PORT = Number(process.env.PORT || 8080);
// כשמוגדר "1", מתיר גישה גם מכתובות שאינן ברשת פרטית (לא מומלץ)
export const ALLOW_PUBLIC = process.env.CV_ALLOW_PUBLIC === '1';

for (const dir of [DATA_DIR, SNAP_DIR, CLIP_DIR]) fs.mkdirSync(dir, { recursive: true });
