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
let directPeer = null, directChannel = null, directSignalEs = null, directPin = '';
const connected = () => directMode() ? directChannel?.readyState === 'open' : es?.readyState === EventSource.OPEN;
const rateLimited = () => !directMode() && blockedUntil > Date.now();

// ---------- results come back directly via DataChannel or on <topic>-r ----------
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

function closeSignal() {
  const s = directSignalEs;
  directSignalEs = null;
  if (s) {
    try { s.onopen = s.onerror = s.onmessage = null; } catch {}
    try { s.close(); } catch {}
  }
}

function closeDirect(reason = '') {
  closeSignal();
  directPin = '';
  if ($('directPin')) $('directPin').textContent = '— — — — —';
  const ch = directChannel;
  const peer = directPeer;
  directChannel = null;
  directPeer = null;
  if (ch) {
    try { ch.onopen = ch.onclose = ch.onerror = ch.onmessage = null; } catch {}
    try { ch.close(); } catch {}
  }
  if (peer) {
    try { peer.ondatachannel = peer.onconnectionstatechange = peer.oniceconnectionstatechange = null; } catch {}
    try { peer.close(); } catch {}
  }
  if (reason) showDirectMsg(reason, false);
  updateConnection();
}

function updateConnection() {
  const blocked = rateLimited();
  const isConnected = connected();
  const isConnecting = directMode() && !isConnected && Boolean(directPeer);
  const dot = $('netDot');
  dot.classList.toggle('on', isConnected && !blocked);
  dot.classList.toggle('warn', blocked || (!isConnected && (isConnecting || (!directMode() && es?.readyState === EventSource.CONNECTING))));
  $('manual').querySelector('button').disabled = blocked || sending;
  $('disconnectDirect').hidden = !directMode() || !directPeer;
  $('switchDirect').hidden = directMode() || !blocked;
  if (directMode() && isConnected && $('directSetup').open) $('directSetup').open = false;

  const seconds = Math.ceil((blockedUntil - Date.now()) / 1000);
  $('netText').textContent = blocked
    ? 'Kênh ntfy.sh tạm dừng gửi. Thử lại sau ' + (seconds >= 60 ? Math.ceil(seconds / 60) + ' phút' : seconds + ' giây') + '.'
    : directMode()
      ? (isConnected
        ? 'Đã kết nối trực tiếp qua Wi-Fi (không giới hạn).'
        : isConnecting
          ? (directPin ? 'Đang chờ máy tính nhập mã ' + directPin + '…' : 'Đang chờ ghép nối trực tiếp qua Wi-Fi…')
          : 'Chưa kết nối. Bấm Tạo mã 5 số để ghép với máy tính.')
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
  $('pairPill').hidden = directMode();
  if (directMode()) {
    $('setup').hidden = true;
    $('directSetup').open = !connected();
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

$('createOffer').onclick = async () => {
  $('createOffer').disabled = true;
  $('directOffer').value = '';
  $('directAnswer').value = '';
  showDirectMsg('');
  try {
    closeDirect('');
    const pin = String(10000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 90000));
    const sid = [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join('');
    const peer = DirectPeer.create();
    directPeer = peer;
    directPin = pin;
    $('directPin').textContent = pin;
    const ch = peer.createDataChannel('scanner');
    directChannel = ch;
    ch.onopen = () => {
      if (ch !== directChannel) return;
      closeSignal();
      $('directSetup').open = false;
      showDirectMsg('Đã kết nối trực tiếp qua Wi-Fi!', true);
      updateConnection();
    };
    ch.onclose = () => {
      if (ch !== directChannel) return;
      closeDirect('Đã ngắt kết nối với máy tính.');
    };
    ch.onerror = () => {
      if (ch !== directChannel) return;
      showDirectMsg('Lỗi kênh truyền trực tiếp.');
      updateConnection();
    };
    ch.onmessage = event => {
      if (ch !== directChannel) return;
      try { receiveResult(JSON.parse(event.data)); } catch {}
    };
    const handleState = () => {
      if (peer !== directPeer) return;
      const cs = peer.connectionState;
      const ics = peer.iceConnectionState;
      if (cs === 'failed' || ics === 'failed') {
        closeDirect('Không kết nối được qua Wi-Fi. Kiểm tra 2 máy cùng Wi-Fi và tắt cách ly thiết bị (AP isolation).');
      } else if (cs === 'closed' && directChannel) {
        closeDirect('Đã ngắt kết nối với máy tính.');
      }
    };
    peer.onconnectionstatechange = handleState;
    peer.oniceconnectionstatechange = handleState;

    showDirectMsg('Đang tạo mã 5 số…', true);
    await peer.setLocalDescription(await peer.createOffer());
    const offer = await DirectPeer.describe(peer);
    if (peer !== directPeer) return;
    $('directOffer').value = offer;

    const sig = new EventSource(`${NTFY}/ttsscan-p-${pin}-a/sse?since=10s`);
    directSignalEs = sig;
    let answered = false;
    sig.onmessage = async ev => {
      if (sig !== directSignalEs || peer !== directPeer || answered) return;
      try {
        const m = JSON.parse(ev.data);
        if (m.event !== 'message') return;
        const d = JSON.parse(m.message);
        if (!d || d.sid !== sid || !d.answer) return;
        answered = true;
        closeSignal();
        showDirectMsg('Đã nhận phản hồi từ máy tính, đang kết nối Wi-Fi…', true);
        await peer.setRemoteDescription(DirectPeer.decode(d.answer, 'answer'));
        updateConnection();
      } catch {
        answered = false;
      }
    };

    try {
      const res = await fetch(`${NTFY}/ttsscan-p-${pin}-o`, {
        method: 'POST',
        body: JSON.stringify({ sid, offer })
      });
      if (peer !== directPeer) return;
      if (res.ok) {
        showDirectMsg('Nhập mã ' + pin + ' trên máy tính rồi bấm Kết nối.', true);
      } else {
        closeSignal();
        showDirectMsg('Không gửi được mã 5 số (' + res.status + '). Dùng mục Ghép thủ công bên dưới.');
      }
    } catch {
      if (peer !== directPeer) return;
      closeSignal();
      showDirectMsg('Không gửi được mã 5 số (lỗi mạng). Dùng mục Ghép thủ công bên dưới.');
    }
  } catch {
    closeDirect('');
    showDirectMsg('Không tạo được mã ghép trực tiếp. Kiểm tra Wi-Fi và thử lại.');
  } finally {
    $('createOffer').disabled = false;
    updateConnection();
  }
};

$('copyOffer').onclick = async () => {
  const val = $('directOffer').value;
  if (!val) {
    showDirectMsg('Hãy bấm "Tạo mã yêu cầu" trước.');
    return;
  }
  try {
    await navigator.clipboard.writeText(val);
    showDirectMsg('Đã sao chép mã yêu cầu!', true);
  } catch {
    try {
      $('directOffer').select();
      document.execCommand('copy');
      showDirectMsg('Đã sao chép mã yêu cầu!', true);
    } catch {
      showDirectMsg('Không tự sao chép được. Hãy giữ chọn ô mã và sao chép thủ công.');
    }
  }
};

$('connectDirect').onclick = async () => {
  if (!directPeer) {
    showDirectMsg('Hãy bấm "Tạo mã yêu cầu" trước.');
    return;
  }
  const ans = $('directAnswer').value.trim();
  if (!ans) {
    showDirectMsg('Vui lòng dán mã phản hồi từ máy tính.');
    $('directAnswer').focus();
    return;
  }
  $('connectDirect').disabled = true;
  try {
    closeSignal();
    await directPeer.setRemoteDescription(DirectPeer.decode(ans, 'answer'));
    $('directAnswer').value = '';
    showDirectMsg('Đang thiết lập kết nối trực tiếp…', true);
    updateConnection();
  } catch {
    showDirectMsg('Mã phản hồi không hợp lệ. Kiểm tra lại hoặc tạo mã yêu cầu mới.');
  } finally {
    $('connectDirect').disabled = false;
  }
};

$('disconnectDirect').onclick = () => {
  closeDirect('');
  $('directOffer').value = '';
  $('directAnswer').value = '';
  $('directSetup').open = true;
  showDirectMsg('Đã ngắt kết nối.', false);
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
      directChannel.send(payload);
      setLog(id, 'Đã gửi trực tiếp · đang chờ Seller Center', 'warn');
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
