{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ls = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const NTFY = 'https://ntfy.sh';
$('platform').value = ls.get('platform', 'auto');
if (!$('platform').value) $('platform').value = 'auto';
$('platform').onchange = () => ls.set('platform', $('platform').value);
if (location.pathname.endsWith('/app.html') && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
  $('appLink').href = './';
  $('appLink').textContent = 'Bản Web';
}
let installPrompt;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  $('installApp').hidden = false;
});
$('installApp').onclick = async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  installPrompt = null;
  $('installApp').hidden = true;
};

// ---------- pairing code (random, kept on this phone for optional ntfy.sh fallback) ----------
let pair = ls.get('pair', '');
if (!pair) {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', r = crypto.getRandomValues(new Uint8Array(8));
  pair = [...r].map(x => A[x % A.length]).join(''); ls.set('pair', pair);
}
const topic = 'ttsscan-' + pair.toLowerCase();
$('pairPill').textContent = pair; $('pairBig').textContent = pair;
$('setup').hidden = ls.get('paired', false);
$('setupDone').onclick = () => { ls.set('paired', true); $('setup').hidden = true; };
$('showPair').onclick = e => { e.preventDefault(); $('setup').hidden = false; };

const pending = new Map();
const names = { shopee: 'Shopee', tiktok: 'TikTok Shop' };
const transport = $('transport');
transport.value = ls.get('transport', 'direct') === 'relay' ? 'relay' : 'direct';
const directMode = () => transport.value === 'direct';
const genPin = () => String(10000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 90000));
let directPin = String(ls.get('directPin', '') || '');
if (!/^\d{5}$/.test(directPin)) {
  directPin = genPin();
  ls.set('directPin', directPin);
}
if ($('directPin')) $('directPin').textContent = directPin;
let mqttLink = null, pcOnline = false;
const connected = () => directMode() ? Boolean(mqttLink && mqttLink.ready) : es?.readyState === EventSource.OPEN;
const rateLimited = () => !directMode() && blockedUntil > Date.now();

// ---------- results come back via MQTT-WSS (5-digit PIN) or on ntfy <topic>-r ----------
let es = null;
let blockedUntil = Number(ls.get('sendBlockedUntil', 0)) || 0;
let blockedCode = String(ls.get('sendBlockedCode', '') || '');
let sending = false;
if (blockedUntil > Date.now() && blockedCode) $('code').value = blockedCode;

function showDirectMsg(text, ok = false) {
  const el = $('directMsg');
  if (!el) return;
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'dmsg';
    return;
  }
  el.hidden = false;
  el.textContent = text;
  el.className = ok ? 'dmsg ok' : 'dmsg';
}

function closeDirect(reason = '') {
  pcOnline = false;
  const link = mqttLink;
  mqttLink = null;
  if (link) {
    try { link.close(); } catch {}
  }
  if (reason) showDirectMsg(reason, false);
  updateConnection();
}

function connectMqtt(pin = directPin) {
  closeDirect('');
  directPin = pin;
  ls.set('directPin', pin);
  if ($('directPin')) $('directPin').textContent = pin;
  if (!directMode()) return;

  const base = `ttsscan/v2/${pin}`;
  const link = new DirectPeer.MqttLink(DirectPeer.MQTT_BROKER_URL, {
    onOpen() {
      if (mqttLink !== link) return;
      link.subscribe(`${base}/res`);
      link.subscribe(`${base}/ctrl`);
      link.publish(`${base}/ctrl`, { type: 'ping', from: 'phone' });
      showDirectMsg(pcOnline ? `Đã kết nối máy tính (mã ${pin})!` : `Sẵn sàng! Nhập mã ${pin} trên máy tính rồi bấm Kết nối.`, true);
      updateConnection();
    },
    onClose() {
      if (mqttLink !== link) return;
      pcOnline = false;
      updateConnection();
    },
    onMessage(topic, payload) {
      if (mqttLink !== link) return;
      try {
        const d = JSON.parse(payload);
        if (topic === `${base}/ctrl`) {
          if (d && d.from === 'pc') {
            pcOnline = true;
            if (d.type === 'hello') link.publish(`${base}/ctrl`, { type: 'pong', from: 'phone' });
            $('directSetup').open = false;
            showDirectMsg(`Đã kết nối máy tính (mã ${pin})!`, true);
            updateConnection();
          }
        } else if (topic === `${base}/res`) {
          pcOnline = true;
          receiveResult(d);
          updateConnection();
        }
      } catch {}
    }
  });
  mqttLink = link;
  updateConnection();
}

function updateConnection() {
  const blocked = rateLimited();
  const isConnected = connected();
  const isConnecting = directMode() && !isConnected && Boolean(mqttLink);
  const dot = $('netDot');
  dot.classList.toggle('on', isConnected && !blocked);
  dot.classList.toggle('warn', blocked || (!isConnected && (isConnecting || (!directMode() && es?.readyState === EventSource.CONNECTING))));
  $('manual').querySelector('button').disabled = blocked || sending;
  $('disconnectDirect').hidden = !directMode() || isConnected;
  $('switchDirect').hidden = directMode() || !blocked;
  if (directMode()) $('pairPill').textContent = directPin;
  else $('pairPill').textContent = pair;

  const seconds = Math.ceil((blockedUntil - Date.now()) / 1000);
  $('netText').textContent = blocked
    ? 'Kênh ntfy.sh tạm dừng gửi. Thử lại sau ' + (seconds >= 60 ? Math.ceil(seconds / 60) + ' phút' : seconds + ' giây') + '.'
    : directMode()
      ? (isConnected
        ? (pcOnline
          ? `Đã kết nối máy tính (mã ${directPin} · mọi Wi-Fi/4G, không giới hạn).`
          : `Sẵn sàng (mã ${directPin}) — nhập mã trên máy tính để kết nối.`)
        : 'Đang kết nối kênh mã 5 số…')
      : isConnected
        ? 'Đã kết nối kênh ntfy.sh. Máy tính sẽ trả kết quả ở đây.'
        : 'Đang kết nối kênh ntfy.sh…';
}

function retryDelay(value) {
  if (value && /^\d+$/.test(value)) return Math.max(1000, Number(value) * 1000);
  const until = value ? Date.parse(value) : NaN;
  return Number.isFinite(until) && until > Date.now() ? until - Date.now() : 60000;
}

function listen() {
  try { es && es.close(); } catch {}
  es = null;
  if (directMode()) return;
  es = new EventSource(`${NTFY}/${topic}-r/sse?since=60s`);
  es.onopen = updateConnection;
  es.onerror = updateConnection;
  es.onmessage = ev => {
    try {
      const m = JSON.parse(ev.data); if (m.event !== 'message') return;
      receiveResult(JSON.parse(m.message));
    } catch {}
  };
}
function receiveResult(r) {
  const id = String(r.id);
  const job = pending.get(id);
  if (!job || !r.status) return;
  if (job.platform !== 'auto' && (r.platform || 'tiktok') !== job.platform) return;
  const platform = names[r.platform] || 'TikTok Shop';
  job.results.set(platform + (r.shop ? ' / ' + r.shop : ''), r);
  const message = [...job.results].map(([label, result]) => label + ': ' + result.status).join(' | ');
  setLog(id, message, [...job.results.values()].some(result => result.found !== false) ? 'ok' : 'warn');
}

function selectTransport() {
  $('directSetup').hidden = !directMode();
  $('showPair').hidden = directMode();
  $('pairPill').hidden = false;
  if (directMode()) {
    $('setup').hidden = true;
    $('directSetup').open = !pcOnline;
    connectMqtt(directPin);
  } else {
    closeDirect('');
    showDirectMsg('');
    $('setup').hidden = ls.get('paired', false);
  }
  listen();
  updateConnection();
}
transport.onchange = () => { ls.set('transport', transport.value); selectTransport(); };
$('switchDirect').onclick = () => {
  transport.value = 'direct';
  ls.set('transport', 'direct');
  selectTransport();
};

$('createOffer').onclick = () => {
  const pin = genPin();
  $('directSetup').open = true;
  connectMqtt(pin);
};

$('disconnectDirect').onclick = () => {
  connectMqtt(directPin);
};

selectTransport();
setInterval(updateConnection, 1000);

// ---------- send a scanned code ----------
const recent = new Map();
async function send(raw, manual = false) {
  let code = String(raw || '').trim();
  const m = code.match(/order_no=(\d{15,22})/); if (m) code = m[1];
  code = code.replace(/\s+/g, '').slice(0, 60);
  if (!/^[a-z0-9_-]{4,60}$/i.test(code)) { alertMsg('Mã quét không hợp lệ.'); return false; }
  if (sending || rateLimited()) return false;
  const platform = $('platform').value;
  if (!connected()) { alertMsg('Chưa kết nối. Giữ mã và thử gửi lại.'); return false; }
  for (const [key, time] of recent) if (Date.now() - time >= 5000) recent.delete(key);
  if (!manual && recent.has(code) && Date.now() - recent.get(code) < 5000) return false;
  recent.set(code, Date.now());
  sending = true;
  updateConnection();
  const id = crypto.randomUUID();
  addLog(id, code, 'Đang gửi · ' + (names[platform] || 'Tự động'));
  const job = { platform, results: new Map() };
  pending.set(id, job);
  const waiting = setTimeout(() => {
    if (pending.has(id) && !job.results.size) setLog(id, 'Chưa nhận phản hồi. Kiểm tra kết nối và tab Seller Center trên máy tính.', 'warn');
  }, 15000);
  const expiry = setTimeout(() => pending.delete(id), 90000);
  function failed(message) {
    clearTimeout(waiting);
    clearTimeout(expiry);
    pending.delete(id);
    recent.delete(code);
    setLog(id, message, 'bad');
  }
  ping();
  try {
    const payload = JSON.stringify({ id, code, platform, shop: '' });
    if (directMode()) {
      const ok = mqttLink && mqttLink.publish(`ttsscan/v2/${directPin}/scan`, payload);
      if (!ok) { failed('Chưa kết nối kênh mã 5 số. Kiểm tra mạng và thử lại.'); return false; }
      setLog(id, 'Đã gửi · đang chờ Seller Center', 'warn');
      return true;
    }
    const r = await fetch(`${NTFY}/${topic}`, { method: 'POST', body: payload });
    if (r.status === 429) {
      blockedUntil = Date.now() + retryDelay(r.headers.get('Retry-After'));
      blockedCode = code;
      ls.set('sendBlockedUntil', blockedUntil);
      ls.set('sendBlockedCode', code);
      $('code').value = code;
      failed('Kênh ntfy.sh đã giới hạn gửi. Đã giữ mã trong ô nhập — hãy chuyển sang Trực tiếp qua Wi-Fi hoặc chờ hết giới hạn.');
      return false;
    }
    if (!r.ok) { failed('Lỗi gửi (' + r.status + ')'); return false; }
    if (blockedCode === code) { blockedCode = ''; ls.set('sendBlockedCode', ''); }
    if (!job.results.size) setLog(id, 'Đã gửi · đang chờ ' + (names[platform] || 'Seller Center'), 'warn');
    return true;
  } catch {
    if (!job.results.size) failed('Không gửi được. Kiểm tra mạng rồi thử lại.');
    return Boolean(job.results.size);
  } finally {
    sending = false;
    updateConnection();
  }
}
$('manual').onsubmit = async e => {
  e.preventDefault();
  const raw = $('code').value;
  if (await send(raw, true) && $('code').value === raw) $('code').value = '';
};
function alertMsg(t) { addLog('m' + Date.now(), '—', t); }

// ---------- live camera ----------
let stream = null, timer = null, det = null, zx = null, track = null, torch = false;
let lastCameraCode = '', lastCameraAt = 0;
async function detector() {
  if (det !== null) return det;
  det = false;
  try { if ('BarcodeDetector' in window) { const f = await BarcodeDetector.getSupportedFormats(); if (f.length) det = new BarcodeDetector({ formats: f.filter(x => x !== 'unknown') }); } } catch {}
  return det;
}
async function loadZX() {
  for (const src of ['https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js', 'https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js']) {
    if (window.ZXing) break;
    await new Promise(ok => { const s = document.createElement('script'); s.src = src; s.onload = s.onerror = ok; setTimeout(ok, 10000); document.head.appendChild(s); });
  }
  return window.ZXing ? new ZXing.BrowserMultiFormatReader() : null;
}
function pick(vals) {
  const v = vals.map(s => String(s).trim()).filter(Boolean);
  return v.find(s => /^\d{15,22}$/.test(s)) || v.find(s => /^[A-Z]{2,}[A-Z0-9]{8,}$/i.test(s)) || v.sort((a, b) => b.length - a.length)[0] || null;
}
async function startCam() {
  $('cam').innerHTML = '<video id="vid" playsinline muted autoplay></video><div class="frame"></div><div class="laser"></div><div class="flash" id="flash"></div>';
  const vid = $('vid');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, focusMode: 'continuous' }, audio: false });
  } catch (e) {
    stopCam();
    alertMsg(e.name === 'NotAllowedError' ? 'Chưa cho phép camera: bấm biểu tượng ổ khoá/cài đặt trang trên thanh địa chỉ → Camera → Cho phép, rồi tải lại.' : 'Không mở được camera (' + e.name + ').');
    return;
  }
  vid.srcObject = stream; await vid.play().catch(() => {});
  track = stream.getVideoTracks()[0];
  try { const c = track.getCapabilities && track.getCapabilities(); $('torchBtn').hidden = !(c && c.torch); } catch {}
  $('camBtn').textContent = 'Tắt camera';
  const d = await detector();
  if (d) {
    const c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
    let busy = false;
    timer = setInterval(async () => {
      if (busy || !vid.videoWidth) return; busy = true;
      try {
        c.width = vid.videoWidth; c.height = vid.videoHeight; x.drawImage(vid, 0, 0);
        const r = await d.detect(c);
        if (r.length) { const t = pick(r.map(b => b.rawValue)); if (t) hit(t); }
      } catch {} finally { busy = false; }
    }, 180);
  } else {
    zx = await loadZX();
    if (!zx) { alertMsg('Máy này không đọc được mã vạch trên trình duyệt. Mở trang bằng Chrome.'); return; }
    zx.decodeFromStream(stream, vid, r => { if (r) hit(r.getText()); }).catch(() => {});
  }
}
async function hit(text) {
  const code = text.trim();
  if (sending || rateLimited() || !connected() || (lastCameraCode === code && Date.now() - lastCameraAt < 5000)) return;
  lastCameraCode = code;
  lastCameraAt = Date.now();
  if (await send(code)) {
    const f = $('flash'); if (f) { f.classList.add('on'); setTimeout(() => f.classList.remove('on'), 80); }
    try { navigator.vibrate && navigator.vibrate(80); } catch {}
    beep();
  } else {
    lastCameraCode = '';
    lastCameraAt = 0;
  }
}
function stopCam() {
  lastCameraCode = '';
  lastCameraAt = 0;
  clearInterval(timer); timer = null;
  try { zx && zx.reset(); } catch {}
  try { stream && stream.getTracks().forEach(t => t.stop()); } catch {}
  stream = null; track = null; torch = false;
  $('cam').innerHTML = '<div>Bấm <b>Bật camera</b> rồi đưa mã vạch vào khung</div>';
  $('camBtn').textContent = 'Bật camera'; $('torchBtn').hidden = true;
}
$('camBtn').onclick = () => stream ? stopCam() : startCam();
$('torchBtn').onclick = async () => { try { torch = !torch; await track.applyConstraints({ advanced: [{ torch }] }); } catch {} };
document.addEventListener('visibilitychange', () => { if (document.hidden && stream) stopCam(); });

let ac = null;
function ping() { try { ac = ac || new AudioContext(); } catch {} }
function beep() { try { const o = ac.createOscillator(); o.frequency.value = 1300; o.connect(ac.destination); o.start(); o.stop(ac.currentTime + .09); } catch {} }

// ---------- log ----------
const cls = s => /không tìm thấy|lỗi|hủy|không thành công|từ chối|hết lượt/i.test(s) ? 'bad' : /hoàn tất|đã giao|hoàn thành/i.test(s) ? 'ok' : 'warn';
function addLog(id, code, msg) {
  const li = document.createElement('li'); li.dataset.id = id;
  li.innerHTML = `<time>${new Date().toLocaleTimeString('vi-VN')}</time><span class="code">${esc(code)}</span><span class="res warn">${esc(msg)}</span>`;
  $('log').prepend(li); while ($('log').children.length > 50) $('log').lastChild.remove();
}
function setLog(id, status, force) {
  document.querySelectorAll(`li[data-id="${CSS.escape(id)}"] .res`).forEach(el => { el.textContent = status || '—'; el.className = 'res ' + (force || cls(status)); });
}
}
