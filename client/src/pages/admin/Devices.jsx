import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import Modal from '../../components/Modal.jsx';

const TYPE_LABELS = { reolink: 'Reolink (NVR / מצלמה)', reolink_uid: 'Reolink לפי UID (ניסיוני)', onvif: 'ONVIF (כל יצרן)', rtsp: 'RTSP ידני' };
// סוגים בלי כתובת IP, שבהם מוסיפים ערוצים ידנית
const MANUAL = new Set(['rtsp', 'reolink_uid']);
const EMPTY = { name: '', type: 'reolink', host: '', uid: '', channel_list: '1,2', http_port: 80, https: false, rtsp_port: 554, onvif_port: 8000, username: '', password: '', live_protocol: 'rtsp', enabled: true };

export default function Devices() {
  const [devices, setDevices] = useState(null);
  const [err, setErr] = useState('');
  const [editing, setEditing] = useState(null); // device | EMPTY
  const [addChannelTo, setAddChannelTo] = useState(null);
  const [msg, setMsg] = useState('');
  const [showHidden, setShowHidden] = useState({});

  const load = useCallback(() => api('/admin/devices').then((r) => setDevices(r.devices)).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const updateChannel = async (c, patch) => {
    try { await api(`/admin/channels/${c.id}`, { method: 'PUT', body: patch }); load(); } catch (e) { setErr(e.message); }
  };
  const removeChannel = async (c) => {
    if (!confirm(`למחוק את הערוץ "${c.name}"?`)) return;
    await api(`/admin/channels/${c.id}`, { method: 'DELETE' }).catch((e) => setErr(e.message));
    load();
  };
  const removeDevice = async (d) => {
    if (!confirm(`למחוק את "${d.name}" ואת כל הערוצים שלו?`)) return;
    await api(`/admin/devices/${d.id}`, { method: 'DELETE' }).catch((e) => setErr(e.message));
    load();
  };
  const syncChannels = async (d) => {
    setMsg('');
    try {
      const r = await api(`/admin/devices/${d.id}/sync-channels`, { method: 'POST', body: {} });
      setMsg(`נמצאו ${r.channels} ערוצים ב-"${d.name}". ערוצים חדשים נוספו.`);
      load();
    } catch (e) { setErr(e.message); }
  };

  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 14 }}>
        <h1 style={{ margin: 0 }}>מכשירים ומצלמות</h1>
        <div className="spacer" />
        <button className="primary" onClick={() => setEditing({ ...EMPTY })}>+ הוספת מכשיר</button>
      </div>
      {err && <div className="error" onClick={() => setErr('')}>{err}</div>}
      {msg && <div className="notice">{msg}</div>}
      {devices && !devices.length && (
        <div className="card">
          <h2>אין עדיין מכשירים</h2>
          <p>לחץ "הוספת מכשיר" והזן את פרטי ה-NVR: כתובת IP, שם משתמש וסיסמה.</p>
          <div className="notice small">
            <strong>לפני שמתחילים:</strong>
            <ul style={{ margin: '6px 0 0', paddingInlineStart: 18 }}>
              <li>ב-NVR (לקוח Reolink → הגדרות → רשת → מתקדם → הגדרות שרת) הפעל RTSP, HTTP (או HTTPS) ו-ONVIF.</li>
              <li>ה-NVR נמצא באתר אחר, לכן המחשב הזה צריך גישה לרשת שלו דרך Tailscale או VPN. אחרי החיבור, כפתור "בדיקת נגישות" יראה אם הכתובת זמינה.</li>
              <li>מומלץ ליצור ב-NVR משתמש ייעודי לאתר.</li>
            </ul>
          </div>
        </div>
      )}
      {devices?.map((d) => (
        <div key={d.id} className="card">
          <div className="row">
            <h2 style={{ margin: 0 }}>{d.name}</h2>
            <span className="badge">{TYPE_LABELS[d.type]}</span>
            {!d.enabled && <span className="badge">מושבת</span>}
            <span className="muted small ltr">{d.type === 'reolink_uid' ? `UID ${d.uid}` : d.host}</span>
            <div className="spacer" />
            {!MANUAL.has(d.type) && <button onClick={() => syncChannels(d)}>סנכרון ערוצים</button>}
            {MANUAL.has(d.type) && <button onClick={() => setAddChannelTo(d)}>+ ערוץ</button>}
            <button onClick={() => setEditing(d)}>עריכה</button>
            <button className="danger" onClick={() => removeDevice(d)}>מחיקה</button>
          </div>
          {d.channels.length > 0 && (
            <table className="table" style={{ marginTop: 10 }}>
              <thead>
                <tr><th style={{ width: 150 }}>תצוגה</th><th>שם</th><th>מוצג</th>{d.type !== 'reolink_uid' && <><th>התראות תנועה</th><th>PTZ</th></>}<th /></tr>
              </thead>
              <tbody>
                {d.channels.filter((c) => c.enabled || showHidden[d.id]).map((c) => (
                  <tr key={c.id} style={{ opacity: c.enabled ? 1 : 0.55 }}>
                    <td>{c.enabled ? <Preview id={c.id} /> : <span className="muted small">מוסתר</span>}</td>
                    <td><NameInput value={c.name} onSave={(name) => updateChannel(c, { name })} />{d.type === 'reolink_uid' && <div className="muted small">ערוץ {c.idx + 1} ב-NVR</div>}</td>
                    <td><input type="checkbox" checked={c.enabled} onChange={(e) => updateChannel(c, { enabled: e.target.checked })} aria-label="מוצג" /></td>
                    {d.type !== 'reolink_uid' && <>
                      <td><input type="checkbox" checked={c.motion_alerts} onChange={(e) => updateChannel(c, { motion_alerts: e.target.checked })} aria-label="התראות תנועה" /></td>
                      <td><input type="checkbox" checked={c.ptz} onChange={(e) => updateChannel(c, { ptz: e.target.checked })} aria-label="PTZ" /></td>
                    </>}
                    <td>{MANUAL.has(d.type) && <button className="danger small" onClick={() => removeChannel(c)}>מחיקה</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {d.channels.some((c) => !c.enabled) && (
            <button className="ghost small" style={{ marginTop: 6 }} onClick={() => setShowHidden({ ...showHidden, [d.id]: !showHidden[d.id] })}>
              {showHidden[d.id] ? 'הסתר ערוצים מוסתרים' : `הצג ${d.channels.filter((c) => !c.enabled).length} ערוצים מוסתרים (ריקים)`}
            </button>
          )}
          {d.type === 'reolink_uid' && (
            <p className="muted small" style={{ marginBottom: 0 }}>
              חיבור ניסיוני דרך שרתי Reolink: שידור חי בלבד (בלי היסטוריה, PTZ והתראות תנועה מה-NVR). זיהוי חניות עובד. מצב החיבור מופיע בדף "מצב מערכת".
            </p>
          )}
          {!d.channels.length && <p className="muted small">אין ערוצים. {d.type === 'rtsp' ? 'הוסף ערוץ עם כתובת RTSP.' : d.type === 'reolink_uid' ? 'הוסף ערוץ עם "+ ערוץ".' : 'לחץ "סנכרון ערוצים" אחרי שהחיבור תקין.'}</p>}
        </div>
      ))}
      {editing && <DeviceForm device={editing} onClose={() => setEditing(null)} onSaved={(m) => { setEditing(null); setMsg(m); load(); }} />}
      {addChannelTo && <AddChannel device={addChannelTo} onClose={() => setAddChannelTo(null)} onSaved={() => { setAddChannelTo(null); load(); }} />}
    </div>
  );
}

function Preview({ id }) {
  const [ok, setOk] = useState(true);
  const [t] = useState(Date.now());
  return ok
    ? <img className="thumb" style={{ width: 140 }} src={`/api/channels/${id}/snapshot.jpg?q=sub&t=${t}`} alt="" loading="lazy" onError={() => setOk(false)} />
    : <span className="muted small">אין תמונה</span>;
}

function NameInput({ value, onSave }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <input value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() && v !== value && onSave(v.trim())} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()} aria-label="שם ערוץ" />;
}

function DeviceForm({ device, onClose, onSaved }) {
  const isNew = !device.id;
  const [f, setF] = useState({ ...EMPTY, ...device, password: '' });
  const [test, setTest] = useState(null);
  const [reach, setReach] = useState(null);
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const body = () => ({ ...f, id: device.id });

  const run = async (label, fn) => {
    setBusy(label); setErr('');
    try { await fn(); } catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const doReach = () => run('reach', async () => setReach(await api('/admin/devices/reachability', { method: 'POST', body: body() })));
  const doTest = () => run('test', async () => {
    const r = await api('/admin/devices/test', { method: 'POST', body: body() });
    setTest(r);
    if (r.reach) setReach(r.reach);
  });
  const doDiscover = () => run('discover', async () => setFound((await api('/admin/devices/discover', { method: 'POST', body: {} })).devices));
  const save = () => run('save', async () => {
    if (isNew) {
      const r = await api('/admin/devices', { method: 'POST', body: body() });
      onSaved(r.importError ? `המכשיר נשמר, אבל ייבוא הערוצים נכשל: ${r.importError}`
        : f.type === 'reolink_uid' ? `המכשיר נשמר עם ${r.imported} ערוצים. החיבור דרך שרתי Reolink יכול לקחת עד דקה.` : `המכשיר נשמר. יובאו ${r.imported} ערוצים.`);
    } else {
      await api(`/admin/devices/${device.id}`, { method: 'PUT', body: body() });
      onSaved('השינויים נשמרו.');
    }
  });

  return (
    <Modal title={isNew ? 'הוספת מכשיר' : `עריכת ${device.name}`} onClose={onClose} wide>
      <div className="form-grid">
        <label className="field">סוג
          <select value={f.type} onChange={(e) => { setF({ ...f, type: e.target.value }); setTest(null); setReach(null); }} disabled={!isNew}>
            {Object.entries(TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="field">שם<input value={f.name} onChange={set('name')} placeholder="למשל: NVR שער" /></label>
        {f.type === 'reolink_uid' && <>
          <label className="field">UID<input className="ltr" value={f.uid} onChange={set('uid')} placeholder="מהאפליקציה של Reolink" autoComplete="off" /></label>
          {isNew && <label className="field">מספרי ערוצים ב-NVR<input className="ltr" value={f.channel_list} onChange={set('channel_list')} placeholder="1,2" /></label>}
          <label className="field">שם משתמש<input className="ltr" value={f.username} onChange={set('username')} autoComplete="off" /></label>
          <label className="field">סיסמה{!isNew && device.hasPassword && ' (ריק = ללא שינוי)'}
            <input className="ltr" type="password" value={f.password} onChange={set('password')} autoComplete="new-password" placeholder={!isNew && device.hasPassword ? '••••••••' : ''} />
          </label>
        </>}
        {!MANUAL.has(f.type) && <>
          <label className="field">כתובת IP<input className="ltr" value={f.host} onChange={set('host')} placeholder="192.168.1.100" /></label>
          <label className="field">שם משתמש<input className="ltr" value={f.username} onChange={set('username')} autoComplete="off" /></label>
          <label className="field">סיסמה{!isNew && device.hasPassword && ' (ריק = ללא שינוי)'}
            <input className="ltr" type="password" value={f.password} onChange={set('password')} autoComplete="new-password" placeholder={!isNew && device.hasPassword ? '••••••••' : ''} />
          </label>
          {f.type === 'reolink' && <label className="field">פורט HTTP(S)<input className="ltr" type="number" value={f.http_port} onChange={set('http_port')} /></label>}
          <label className="field">פורט RTSP<input className="ltr" type="number" value={f.rtsp_port} onChange={set('rtsp_port')} /></label>
          <label className="field">פורט ONVIF<input className="ltr" type="number" value={f.onvif_port} onChange={set('onvif_port')} /></label>
          {f.type === 'reolink' && (
            <label className="field">פרוטוקול לשידור חי
              <select value={f.live_protocol} onChange={set('live_protocol')}>
                <option value="rtsp">RTSP (מומלץ)</option>
                <option value="flv">FLV (אם RTSP לא יציב)</option>
              </select>
            </label>
          )}
        </>}
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        {f.type === 'reolink' && <label className="check"><input type="checkbox" checked={f.https} onChange={(e) => setF({ ...f, https: e.target.checked, http_port: e.target.checked ? 443 : 80 })} /> HTTPS</label>}
        <label className="check"><input type="checkbox" checked={f.enabled} onChange={set('enabled')} /> פעיל</label>
      </div>
      {f.type === 'rtsp' && <p className="muted small">במכשיר RTSP ידני מוסיפים ערוצים עם כתובת זרם אחרי השמירה.</p>}
      {f.type === 'reolink_uid' && (
        <div className="notice small" style={{ marginTop: 12 }}>
          <strong>חיבור ניסיוני (Neolink):</strong> מתחבר ל-NVR לפי ה-UID דרך שרתי Reolink, בלי Tailscale. רק <strong>שידור חי</strong> וזיהוי חניות;
          היסטוריה, PTZ והתראות תנועה מה-NVR דורשים חיבור לפי כתובת IP. מספרי הערוצים הם כמו באפליקציה (1 = הערוץ הראשון).
          דורש התקנה חד-פעמית: <span className="ltr">scripts\setup.ps1 -Neolink</span>.
        </div>
      )}

      {f.type === 'reolink_uid' && (
        <div className="row" style={{ marginTop: 16 }}>
          <button onClick={doTest} disabled={!f.uid || !!busy}>{busy === 'test' ? 'מתחבר… (עד דקה)' : 'בדוק חיבור'}</button>
          <span className="muted small">מתחבר לערוץ הראשון ומציג ממנו תמונה</span>
        </div>
      )}

      {!MANUAL.has(f.type) && (
        <div className="row" style={{ marginTop: 16 }}>
          <button onClick={doReach} disabled={!f.host || !!busy}>{busy === 'reach' ? 'בודק…' : 'בדיקת נגישות'}</button>
          <button onClick={doTest} disabled={!f.host || !!busy}>{busy === 'test' ? 'מתחבר…' : 'בדוק חיבור'}</button>
          {f.type === 'onvif' && <button onClick={doDiscover} disabled={!!busy}>{busy === 'discover' ? 'מחפש…' : 'גילוי ברשת'}</button>}
        </div>
      )}

      {reach && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3>נגישות {reach.host}</h3>
          <div className="row">
            {reach.results.map((r) => (
              <span key={r.port} className="badge"><span className={`status-dot ${r.open ? 'good' : 'bad'}`} /> {r.label} ({r.port}): {r.open ? 'פתוח' : 'סגור'}</span>
            ))}
          </div>
          {reach.hints.map((h) => <p key={h} className="small" style={{ marginBottom: 0 }}>• {h}</p>)}
        </div>
      )}
      {found && (
        <div className="card" style={{ marginTop: 12 }}>
          <h3>מכשירים שנמצאו ברשת המקומית</h3>
          {!found.length && <p className="muted small">לא נמצאו. גילוי עובד רק ברשת המקומית; מכשיר באתר אחר מזינים ידנית.</p>}
          {found.map((d) => (
            <div key={d.host} className="row"><span className="ltr">{d.host}:{d.port}</span><button className="small" onClick={() => setF({ ...f, host: d.host, onvif_port: d.port })}>בחר</button></div>
          ))}
        </div>
      )}
      {test && (
        <div className="card" style={{ marginTop: 12 }}>
          {test.ok ? (
            <>
              <h3 className="ok">✓ החיבור הצליח</h3>
              <p className="small muted">{[test.info?.model, test.info?.firmware && `קושחה ${test.info.firmware}`].filter(Boolean).join(' · ')}</p>
              {test.preview && <img src={test.preview} alt="תמונה מהערוץ הראשון" style={{ maxWidth: '100%', maxHeight: 260, borderRadius: 6, marginBottom: 8 }} />}
              <div className="row">
                {test.channels.map((c) => (
                  <span key={c.idx} className="badge"><span className={`status-dot ${c.online ? 'good' : 'unknown'}`} /> {c.name}</span>
                ))}
              </div>
              {f.type !== 'reolink_uid' && <p className="small muted">ערוצים ללא מצלמה יישמרו כמוסתרים.</p>}
            </>
          ) : <div className="error">החיבור נכשל: {test.error}</div>}
        </div>
      )}
      {err && <div className="error" style={{ marginTop: 12 }}>{err}</div>}
      <div className="row" style={{ marginTop: 18 }}>
        <button className="primary" onClick={save} disabled={!f.name || (f.type === 'reolink_uid' ? !f.uid : f.type !== 'rtsp' && !f.host) || !!busy}>{busy === 'save' ? 'שומר…' : 'שמירה'}</button>
        <button onClick={onClose}>ביטול</button>
      </div>
    </Modal>
  );
}

function AddChannel({ device, onClose, onSaved }) {
  const [f, setF] = useState({ name: '', main_url: '', sub_url: '', channel: '' });
  const [err, setErr] = useState('');
  const save = async () => {
    try { await api(`/admin/devices/${device.id}/channels`, { method: 'POST', body: f }); onSaved(); } catch (e) { setErr(e.message); }
  };
  return (
    <Modal title={`ערוץ חדש – ${device.name}`} onClose={onClose}>
      <div className="col">
        <label className="field">שם<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        {device.type === 'reolink_uid' ? (
          <label className="field">מספר ערוץ ב-NVR (כמו באפליקציה)<input className="ltr" type="number" min="1" max="32" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })} /></label>
        ) : <>
        <label className="field">כתובת זרם ראשי<input className="ltr" value={f.main_url} onChange={(e) => setF({ ...f, main_url: e.target.value })} placeholder="rtsp://user:pass@192.168.1.10:554/stream1" /></label>
        <label className="field">כתובת זרם משני (לא חובה)<input className="ltr" value={f.sub_url} onChange={(e) => setF({ ...f, sub_url: e.target.value })} placeholder="rtsp://…/stream2" /></label>
        <p className="muted small" style={{ margin: 0 }}>הכתובות נשמרות מוצפנות.</p>
        </>}
        {err && <div className="error">{err}</div>}
        <div className="row"><button className="primary" onClick={save}>הוספה</button><button onClick={onClose}>ביטול</button></div>
      </div>
    </Modal>
  );
}
