import { Onvif, Discovery } from 'onvif';

/** חיפוש מצלמות ONVIF ברשת המקומית (WS-Discovery). */
export async function discover(timeout = 5000) {
  const found = await Discovery.probe({ timeout });
  const out = new Map();
  for (const cam of found) {
    const href = cam.xaddrs?.[0]?.href || '';
    let host = cam.hostname;
    let port = cam.port;
    try { const u = new URL(href); host = u.hostname; port = Number(u.port) || 80; } catch { /* ignore */ }
    if (host && !out.has(host)) out.set(host, { host, port, xaddr: href });
  }
  return [...out.values()];
}

function makeClient(cfg) {
  return new Onvif({
    hostname: cfg.host, port: cfg.port || 80, username: cfg.username, password: cfg.password,
    timeout: 10000, preserveAddress: true,
  });
}

/** מוסיף שם משתמש וסיסמה לכתובת RTSP שהמצלמה החזירה, ומחליף את הכתובת בכתובת שאיתה התחברנו. */
export function withCredentials(uri, cfg) {
  const u = new URL(uri);
  u.hostname = cfg.host;
  if (cfg.rtspPort) u.port = String(cfg.rtspPort);
  u.username = encodeURIComponent(cfg.username || '');
  u.password = encodeURIComponent(cfg.password || '');
  return u.toString();
}

/**
 * מתחבר למצלמה/NVR ומחזיר ערוצים: לכל מקור וידאו – הפרופיל הראשון (ראשי) והשני (משני).
 */
export async function probe(cfg) {
  const cam = makeClient(cfg);
  try {
    await cam.connect();
    const info = await cam.device.getDeviceInformation().catch(() => ({}));
    const profiles = await cam.media.getProfiles();
    const bySource = new Map();
    for (const p of profiles) {
      const src = p.videoSourceConfiguration?.sourceToken || 'default';
      if (!bySource.has(src)) bySource.set(src, []);
      bySource.get(src).push(p);
    }
    const channels = [];
    let idx = 0;
    for (const [, list] of bySource) {
      list.sort((a, b) => (b.videoEncoderConfiguration?.resolution?.width || 0) - (a.videoEncoderConfiguration?.resolution?.width || 0));
      const main = list[0];
      const sub = list[1] || list[0];
      const mainUri = (await cam.media.getStreamUri({ protocol: 'RTSP', profileToken: main.token })).uri;
      const subUri = sub === main ? mainUri : (await cam.media.getStreamUri({ protocol: 'RTSP', profileToken: sub.token })).uri;
      channels.push({
        idx: idx++,
        name: main.name || `Channel ${idx}`,
        online: true,
        mainUrl: withCredentials(mainUri, cfg),
        subUrl: withCredentials(subUri, cfg),
        mainToken: main.token,
        subToken: sub.token,
        ptz: !!main.PTZConfiguration || !!main.ptzConfiguration,
      });
    }
    return { info: { model: info.model, name: info.manufacturer, firmware: info.firmwareVersion, serial: info.serialNumber }, channels };
  } finally {
    await cam.close().catch(() => {});
  }
}

const PTZ_VECTORS = {
  Left: { x: -1, y: 0, zoom: 0 }, Right: { x: 1, y: 0, zoom: 0 },
  Up: { x: 0, y: 1, zoom: 0 }, Down: { x: 0, y: -1, zoom: 0 },
  ZoomInc: { x: 0, y: 0, zoom: 1 }, ZoomDec: { x: 0, y: 0, zoom: -1 },
};

/** לקוח ONVIF מתמשך לכל מכשיר, לשליטת PTZ ולאירועי תנועה. */
export class OnvifDevice {
  constructor(cfg) {
    this.cfg = cfg;
    this.cam = null;
    this.connecting = null;
  }

  async get() {
    if (this.cam) return this.cam;
    this.connecting ??= (async () => {
      const cam = makeClient(this.cfg);
      try {
        await cam.connect();
        this.cam = cam;
        return cam;
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  async ptz(profileToken, op, speed = 25) {
    const cam = await this.get();
    if (op === 'Stop') return cam.ptz.stop({ profileToken, panTilt: true, zoom: true });
    const v = PTZ_VECTORS[op];
    if (!v) throw new Error('פעולת PTZ לא נתמכת');
    const s = Math.min(1, Math.max(0.05, speed / 64));
    return cam.ptz.continuousMove({ profileToken, velocity: { panTilt: { x: v.x * s, y: v.y * s }, zoom: { x: v.zoom * s } } });
  }

  async presets(profileToken) {
    const cam = await this.get();
    const list = await cam.ptz.getPresets({ profileToken });
    return list.map((p) => ({ id: p.token, name: p.name || p.token }));
  }

  async gotoPreset(profileToken, presetToken) {
    const cam = await this.get();
    return cam.ptz.gotoPreset({ profileToken, presetToken });
  }

  /** האזנה לאירועי תנועה. onMotion(sourceToken|null, isActive) */
  async listenMotion(onMotion, onError) {
    const cam = await this.get();
    cam.on('eventError', (e) => onError?.(e));
    cam.on('event', (msg) => {
      const topic = String(msg?.topic?._ || '');
      if (!/Motion/i.test(topic)) return;
      const items = collectItems(msg?.message);
      const state = items.find((i) => /^(IsMotion|State|Motion)$/i.test(i.name));
      if (!state) return;
      const source = items.find((i) => /source/i.test(i.name))?.value || null;
      onMotion(source, /^(true|1)$/i.test(String(state.value)));
    });
  }

  async close() {
    const cam = this.cam;
    this.cam = null;
    if (cam) await cam.close().catch(() => {});
  }
}

/** אוסף זוגות Name/Value מתוך הודעת אירוע ONVIF בכל מבנה. */
export function collectItems(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach((n) => collectItems(n, out)); return out; }
  const keys = Object.keys(node);
  const nameKey = keys.find((k) => k.toLowerCase() === 'name');
  const valueKey = keys.find((k) => k.toLowerCase() === 'value');
  if (nameKey && valueKey && typeof node[nameKey] !== 'object') out.push({ name: String(node[nameKey]), value: node[valueKey] });
  for (const k of keys) collectItems(node[k], out);
  return out;
}
