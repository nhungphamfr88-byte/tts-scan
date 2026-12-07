// LAN-only WebRTC peer helper (zero 3rd-party STUN/TURN servers), compatible with tts-scan extension v1.7.0.
const DirectPeer = {
  create() {
    return new RTCPeerConnection({ iceServers: [] });
  },
  decode(value, expectedType) {
    const clean = String(value || '').replace(/\s+/g, '');
    if (!clean || clean.length > 24576) {
      throw new Error('Invalid pairing code');
    }
    let description;
    try {
      description = JSON.parse(atob(clean));
    } catch {
      throw new Error('Invalid pairing code');
    }
    if (!description || description.type !== expectedType || typeof description.sdp !== 'string' || !description.sdp) {
      throw new Error('Invalid pairing code');
    }
    return description;
  },
  async describe(peer, timeoutMs = 10000) {
    if (peer.iceGatheringState !== 'complete') {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const sdp = peer.localDescription && peer.localDescription.sdp;
          if (sdp && /a=candidate:/i.test(sdp)) finish();
          else finish(new Error('ICE gathering timeout'));
        }, timeoutMs);
        function check() {
          if (peer.iceGatheringState === 'complete') finish();
        }
        function finish(error) {
          clearTimeout(timer);
          peer.removeEventListener('icegatheringstatechange', check);
          if (error) reject(error);
          else resolve();
        }
        peer.addEventListener('icegatheringstatechange', check);
        check();
      });
    }
    return btoa(JSON.stringify(peer.localDescription.toJSON()));
  }
};

if (typeof module !== 'undefined') module.exports = DirectPeer;
