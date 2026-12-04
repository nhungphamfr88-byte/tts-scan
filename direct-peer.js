const DirectPeer = {
  create() { return new RTCPeerConnection({ iceServers: [] }); },
  decode(value, expectedType) {
    if (!value || value.length > 24576) throw new Error('Invalid pairing code');
    const description = JSON.parse(atob(value.trim()));
    if (description?.type !== expectedType || typeof description.sdp !== 'string') throw new Error('Invalid pairing code');
    return description;
  },
  async describe(peer) {
    if (peer.iceGatheringState !== 'complete') await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('ICE gathering timeout')), 10000);
      function check() { if (peer.iceGatheringState === 'complete') finish(); }
      function finish(error) {
        clearTimeout(timer);
        peer.removeEventListener('icegatheringstatechange', check);
        if (error) reject(error); else resolve();
      }
      peer.addEventListener('icegatheringstatechange', check);
      check();
    });
    return btoa(JSON.stringify(peer.localDescription.toJSON()));
  }
};
