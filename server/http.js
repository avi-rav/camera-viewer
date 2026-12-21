import http from 'node:http';
import https from 'node:https';

const insecureAgent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });
const plainAgent = new http.Agent({ keepAlive: true });

/**
 * בקשת HTTP למכשירים ברשת. NVR משתמש לרוב בתעודה חתומה עצמית, ולכן לא נבדקת התעודה.
 * מחזיר { status, headers, body: Buffer }.
 */
export function request(url, { method = 'GET', body, headers = {}, timeout = 15000 } = {}) {
  const u = new URL(url);
  const isHttps = u.protocol === 'https:';
  const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  if (payload && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (payload) headers['Content-Length'] = payload.length;
  return new Promise((resolve, reject) => {
    const req = (isHttps ? https : http).request(u, {
      method, headers, timeout, agent: isHttps ? insecureAgent : plainAgent,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`זמן ההמתנה ל-${u.host} הסתיים`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
