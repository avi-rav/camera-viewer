import { request } from '../http.js';

const pad = (n) => String(n).padStart(2, '0');

/** Date → אובייקט זמן של Reolink (בשעון המקומי) */
export function toReolinkTime(d) {
  return { year: d.getFullYear(), mon: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), min: d.getMinutes(), sec: d.getSeconds() };
}

/** אובייקט זמן של Reolink → מילישניות (בשעון המקומי) */
export function fromReolinkTime(t) {
  return new Date(t.year, t.mon - 1, t.day, t.hour, t.min, t.sec).getTime();
}

export class ReolinkError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const LOGIN_ERRORS = ['please login first', 'invalid user', 'login failed', 'password wrong'];

/** פענוח רשימת קבצים מתשובת Search. */
export function parseSearchFiles(results) {
  const seen = new Set();
  const files = [];
  for (const r of results) {
    for (const f of r?.value?.SearchResult?.File || []) {
      if (seen.has(f.name)) continue;
      seen.add(f.name);
      files.push({
        name: f.name,
        start: fromReolinkTime(f.StartTime),
        end: fromReolinkTime(f.EndTime),
        size: Number(f.size) || 0,
        type: f.type,
      });
    }
  }
  return files.sort((a, b) => a.start - b.start);
}

/** פענוח ימים עם הקלטות מתשובת Search עם onlyStatus=1. */
export function parseSearchDays(results, year, month) {
  const days = new Set();
  for (const r of results) {
    for (const s of r?.value?.SearchResult?.Status || []) {
      if (s.year !== year || s.mon !== month) continue;
      [...String(s.table || '')].forEach((c, i) => { if (c === '1') days.add(i + 1); });
    }
  }
  return [...days].sort((a, b) => a - b);
}

/** מאתר את הקובץ שמכיל את רגע ts ואת ההיסט בשניות בתוכו; אם ts בפער – הקובץ הבא. */
export function locateFile(files, ts) {
  for (const f of files) {
    if (ts >= f.start && ts < f.end) return { file: f, offset: Math.floor((ts - f.start) / 1000) };
    if (f.start > ts) return { file: f, offset: 0 };
  }
  return null;
}

/** פענוח מצב תנועה ו-AI מתשובות GetMdState / GetAiState. */
export function parseDetectionState(md, ai) {
  const state = { motion: md?.value?.state === 1 };
  const v = ai?.value || {};
  const map = { people: 'people', vehicle: 'vehicle', dog_cat: 'animal', face: 'face', package: 'package' };
  for (const [key, name] of Object.entries(map)) {
    if (v[key]?.support) state[name] = v[key].alarm_state === 1;
  }
  return state;
}

export function parseHdd(res) {
  return (res?.value?.HddInfo || []).map((h) => ({
    number: h.number,
    capacityGB: Math.round((h.capacity || 0) / 1024),
    usedPercent: h.capacity ? Math.round(100 * (1 - (h.size || 0) / h.capacity)) : null,
    mounted: h.mount === 1,
    formatted: h.format === 1,
    type: h.storageType === 1 ? 'HDD' : h.storageType === 2 ? 'SD' : 'לא ידוע',
  }));
}

export class ReolinkClient {
  /** @param {{host:string, port?:number, https?:boolean, username:string, password:string, rtspPort?:number}} cfg */
  constructor(cfg) {
    this.cfg = cfg;
    const proto = cfg.https ? 'https' : 'http';
    const port = cfg.port || (cfg.https ? 443 : 80);
    this.base = `${proto}://${cfg.host}:${port}`;
    this.token = null;
    this.tokenExpires = 0;
    this.loginPromise = null;
  }

  async login() {
    if (this.token && Date.now() < this.tokenExpires) return this.token;
    this.loginPromise ??= (async () => {
      try {
        const res = await request(`${this.base}/cgi-bin/api.cgi?cmd=Login`, {
          method: 'POST',
          body: [{ cmd: 'Login', action: 0, param: { User: { Version: '0', userName: this.cfg.username, password: this.cfg.password } } }],
        });
        const data = this.#parse(res, 'Login');
        const tok = data[0]?.value?.Token;
        if (!tok?.name) throw new ReolinkError('ההתחברות ל-NVR נכשלה');
        this.token = tok.name;
        this.tokenExpires = Date.now() + (Number(tok.leaseTime) || 3600) * 1000 - 60000;
        return this.token;
      } finally {
        this.loginPromise = null;
      }
    })();
    return this.loginPromise;
  }

  async logout() {
    if (!this.token) return;
    try { await this.cmd([{ cmd: 'Logout', action: 0, param: {} }], false); } catch { /* ignore */ }
    this.token = null;
  }

  #parse(res, cmd) {
    const text = res.body.toString('utf8');
    if (res.status === 401 || res.status === 403) throw new ReolinkError('גישה נדחתה על ידי ה-NVR', 'auth');
    if (res.status >= 400) throw new ReolinkError(`ה-NVR החזיר שגיאה ${res.status}`);
    let data;
    try { data = JSON.parse(text); } catch {
      throw new ReolinkError(`תשובה לא צפויה מה-NVR (${cmd}). ודא ש-HTTP/HTTPS מופעל בהגדרות הרשת של ה-NVR`);
    }
    for (const item of data) {
      if (item.code !== 0) {
        const detail = String(item.error?.detail || '');
        if (LOGIN_ERRORS.some((e) => detail.includes(e))) {
          this.token = null;
          throw new ReolinkError(detail.includes('please login') ? 'נדרשת התחברות מחדש' : 'שם משתמש או סיסמה שגויים ל-NVR', detail.includes('please login') ? 'relogin' : 'auth');
        }
        if (detail.includes('locked')) throw new ReolinkError('המשתמש ב-NVR נחסם זמנית בגלל ניסיונות כושלים', 'auth');
      }
    }
    return data;
  }

  /** שליחת פקודות (מערך) ל-api.cgi. מחזיר את מערך התשובות. */
  async cmd(body, retry = true) {
    const token = await this.login();
    const res = await request(`${this.base}/cgi-bin/api.cgi?cmd=${body[0].cmd}&token=${token}`, { method: 'POST', body });
    try {
      return this.#parse(res, body[0].cmd);
    } catch (e) {
      if (e.code === 'relogin' && retry) {
        this.token = null;
        return this.cmd(body, false);
      }
      throw e;
    }
  }

  async one(cmd, param = {}) {
    const [r] = await this.cmd([{ cmd, action: 0, param }]);
    if (r.code !== 0) throw new ReolinkError(`${cmd}: ${r.error?.detail || 'שגיאה'}`);
    return r.value;
  }

  async deviceInfo() {
    const v = await this.one('GetDevInfo');
    return v.DevInfo;
  }

  /** רשימת ערוצים עם שם ומצב חיבור. ערוצים ריקים מסומנים online=false. */
  async channels() {
    const info = await this.deviceInfo();
    let status = [];
    try {
      const v = await this.one('GetChannelstatus');
      status = v.status || [];
    } catch { /* מצלמה בודדת – אין GetChannelstatus */ }
    if (!status.length) {
      return { info, channels: [{ idx: 0, name: info.name || 'Camera', online: true, model: info.model }] };
    }
    return {
      info,
      channels: status.map((s) => ({
        idx: s.channel,
        name: s.name || `Channel ${pad(s.channel + 1)}`,
        online: s.online === 1,
        model: s.typeInfo || '',
      })),
    };
  }

  liveUrl(idx, stream = 'main', protocol = 'rtsp') {
    const { username, password, host } = this.cfg;
    if (protocol === 'flv') {
      return `${this.base}/flv?port=1935&app=bcs&stream=channel${idx}_${stream}.bcs&user=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
    }
    const auth = `${encodeURIComponent(username)}:${encodeURIComponent(password)}`;
    return `rtsp://${auth}@${host}:${this.cfg.rtspPort || 554}/Preview_${pad(idx + 1)}_${stream}`;
  }

  /** ימים בחודש שיש בהם הקלטות. */
  async recordingDays(idx, year, month) {
    const start = new Date(year, month - 1, 1);
    const end = new Date(year, month, 0, 23, 59, 59);
    const res = await this.cmd([{ cmd: 'Search', action: 0, param: { Search: {
      channel: idx, onlyStatus: 1, streamType: 'main', StartTime: toReolinkTime(start), EndTime: toReolinkTime(end),
    } } }]);
    return parseSearchDays(res, year, month);
  }

  /** קבצי הקלטה בטווח. מחולק לבקשות של 6 שעות כי ה-NVR מגביל את מספר התוצאות. */
  async recordings(idx, from, to, stream = 'main') {
    const body = [];
    const STEP = 6 * 3600 * 1000;
    for (let t = from; t < to; t += STEP) {
      body.push({ cmd: 'Search', action: 0, param: { Search: {
        channel: idx, onlyStatus: 0, streamType: stream,
        StartTime: toReolinkTime(new Date(t)), EndTime: toReolinkTime(new Date(Math.min(t + STEP, to) - 1000)),
      } } });
    }
    return parseSearchFiles(await this.cmd(body));
  }

  /** כתובת FLV לניגון קובץ הקלטה מנקודה מסוימת (שניות מתחילת הקובץ). */
  playbackUrl(idx, fileName, seekSec = 0, stream = 'main') {
    const { username, password } = this.cfg;
    return `${this.base}/flv?port=1935&app=bcs&stream=playback.bcs&channel=${idx}&type=${stream === 'sub' ? 1 : 0}` +
      `&start=${encodeURIComponent(fileName)}&seek=${Math.max(0, Math.floor(seekSec))}` +
      `&user=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
  }

  /**
   * כתובת הורדה ישירה של קובץ הקלטה (MP4). ב-NVR צריך קודם להכין את הקובץ עם NvrDownload;
   * במצלמה בודדת מורידים לפי שם הקובץ.
   */
  async downloadUrl(idx, file, stream = 'main') {
    let source = file.name;
    try {
      const [r] = await this.cmd([{ cmd: 'NvrDownload', action: 1, param: { NvrDownload: {
        channel: idx, iLogicChannel: 0, streamType: stream,
        StartTime: toReolinkTime(new Date(file.start)), EndTime: toReolinkTime(new Date(file.end)),
      } } }]);
      const list = r.code === 0 ? r.value?.fileList || [] : [];
      if (list.length) source = list.reduce((a, b) => (Number(b.fileSize) > Number(a.fileSize) ? b : a)).fileName;
    } catch { /* לא NVR – משתמשים בשם הקובץ */ }
    const token = await this.login();
    const out = `rec_${idx}_${file.start}.mp4`;
    return `${this.base}/cgi-bin/api.cgi?cmd=Download&source=${encodeURIComponent(source)}&output=${out}&token=${token}`;
  }

  /** מצב תנועה/AI לכל הערוצים בבקשה אחת. */
  async detectionStates(indexes) {
    const body = indexes.flatMap((ch) => [
      { cmd: 'GetMdState', action: 0, param: { channel: ch } },
      { cmd: 'GetAiState', action: 0, param: { channel: ch } },
    ]);
    const res = await this.cmd(body);
    const out = {};
    indexes.forEach((ch, i) => { out[ch] = parseDetectionState(res[i * 2], res[i * 2 + 1]); });
    return out;
  }

  /** צילום JPEG ישירות מה-NVR. */
  async snapshot(idx, stream = 'sub') {
    const token = await this.login();
    const rs = Math.random().toString(36).slice(2, 10);
    const res = await request(`${this.base}/cgi-bin/api.cgi?cmd=Snap&channel=${idx}&rs=${rs}&snapType=${stream}&token=${token}`, { timeout: 15000 });
    const ct = String(res.headers['content-type'] || '');
    if (res.status !== 200 || !ct.includes('image')) {
      this.token = null;
      throw new ReolinkError('הצילום מה-NVR נכשל');
    }
    return res.body;
  }

  async ptz(idx, op, speed = 25, preset) {
    const param = { channel: idx, op, speed };
    if (preset != null) param.id = preset;
    await this.one('PtzCtrl', param);
  }

  async ptzPresets(idx) {
    const v = await this.one('GetPtzPreset', { channel: idx });
    return (v.PtzPreset || []).filter((p) => p.enable).map((p) => ({ id: p.id, name: p.name }));
  }

  async hdd() {
    const [r] = await this.cmd([{ cmd: 'GetHddInfo', action: 0, param: {} }]);
    return parseHdd(r);
  }
}
