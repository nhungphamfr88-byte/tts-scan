// Zero-dependency MQTT-over-WSS link (works across any Wi-Fi / 4G, unlimited) + legacy DirectPeer helper.
const MQTT_BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';

class MqttLink {
  constructor(url = MQTT_BROKER_URL, opts = {}) {
    this.url = url;
    this.onOpen = opts.onOpen || (() => {});
    this.onClose = opts.onClose || (() => {});
    this.onMessage = opts.onMessage || (() => {});
    this.onError = opts.onError || (() => {});
    this.ws = null;
    this.ready = false;
    this.closed = false;
    this.topics = new Set();
    this.pid = 1;
    this.buf = new Uint8Array(0);
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.retryMs = 1500;
    this.te = new TextEncoder();
    this.td = new TextDecoder();
    this._connect();
  }

  _encLen(n) {
    const out = [];
    do {
      let b = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) b |= 128;
      out.push(b);
    } while (n > 0);
    return out;
  }

  _encStr(s) {
    const b = this.te.encode(String(s));
    return [(b.length >> 8) & 255, b.length & 255, ...b];
  }

  _sendRaw(bytes) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  _connect() {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    this.ready = false;
    this.buf = new Uint8Array(0);

    let ws;
    try {
      ws = new WebSocket(this.url, 'mqtt');
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      this.onError(err);
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws || this.closed) return;
      const cid = 'tts_' + Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4);
      const vh = [0, 4, 77, 81, 84, 84, 4, 2, 0, 45];
      const pl = this._encStr(cid);
      this._sendRaw(new Uint8Array([0x10, ...this._encLen(vh.length + pl.length), ...vh, ...pl]));
    };

    ws.onmessage = ev => {
      if (this.ws !== ws || this.closed) return;
      const chunk = new Uint8Array(ev.data);
      const next = new Uint8Array(this.buf.length + chunk.length);
      next.set(this.buf);
      next.set(chunk, this.buf.length);
      this.buf = next;

      while (this.buf.length >= 2) {
        let mul = 1, rem = 0, i = 1, b;
        do {
          if (i >= this.buf.length) return;
          b = this.buf[i++];
          rem += (b & 127) * mul;
          mul *= 128;
        } while ((b & 128) !== 0);
        if (this.buf.length < i + rem) return;

        const firstByte = this.buf[0];
        const type = firstByte >> 4;
        const body = this.buf.slice(i, i + rem);
        this.buf = this.buf.slice(i + rem);

        if (type === 2 && body.length >= 2 && body[1] === 0) {
          this.ready = true;
          this.retryMs = 1500;
          for (const t of this.topics) this._sendSub(t);
          clearInterval(this.pingTimer);
          this.pingTimer = setInterval(() => {
            if (this.ready) this._sendRaw(new Uint8Array([0xC0, 0x00]));
          }, 25000);
          this.onOpen();
        } else if (type === 3 && body.length >= 2) {
          const tlen = (body[0] << 8) | body[1];
          const qos = (firstByte >> 1) & 3;
          const offset = 2 + tlen + (qos > 0 ? 2 : 0);
          if (offset <= body.length) {
            const topic = this.td.decode(body.slice(2, 2 + tlen));
            const payload = this.td.decode(body.slice(offset));
            this.onMessage(topic, payload);
          }
        }
      }
    };

    ws.onerror = err => {
      if (this.ws !== ws || this.closed) return;
      this.onError(err);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      const wasReady = this.ready;
      this.ready = false;
      this.ws = null;
      clearInterval(this.pingTimer);
      if (!this.closed) {
        if (wasReady) this.onClose();
        this._scheduleReconnect();
      }
    };
  }

  _scheduleReconnect() {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer);
    const delay = this.retryMs;
    this.retryMs = Math.min(5000, Math.round(this.retryMs * 1.5));
    this.reconnectTimer = setTimeout(() => this._connect(), delay);
  }

  _sendSub(topic) {
    const id = (this.pid = (this.pid % 65535) + 1);
    const body = [(id >> 8) & 255, id & 255, ...this._encStr(topic), 0];
    return this._sendRaw(new Uint8Array([0x82, ...this._encLen(body.length), ...body]));
  }

  subscribe(topic) {
    this.topics.add(topic);
    if (this.ready) this._sendSub(topic);
  }

  publish(topic, msg) {
    if (!this.ready) return false;
    const payload = typeof msg === 'string' ? msg : JSON.stringify(msg);
    const body = [...this._encStr(topic), ...this.te.encode(payload)];
    return this._sendRaw(new Uint8Array([0x30, ...this._encLen(body.length), ...body]));
  }

  close() {
    this.closed = true;
    this.ready = false;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; } catch {}
      try { ws.close(); } catch {}
    }
  }
}

const DirectPeer = {
  MQTT_BROKER_URL,
  MqttLink,
  create() {
    return new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    });
  }
};

if (typeof module !== 'undefined') module.exports = DirectPeer;
