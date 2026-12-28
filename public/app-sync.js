// Sincronización en tiempo real entre navegador y OBS (BroadcastChannel + localStorage + MQTT/WSS)
(() => {
  const BROKER = 'wss://broker.emqx.io:8084/mqtt';
  const te = new TextEncoder();
  const td = new TextDecoder();

  function encStr(s) {
    const b = te.encode(s);
    const out = new Uint8Array(2 + b.length);
    out[0] = (b.length >> 8) & 0xff;
    out[1] = b.length & 0xff;
    out.set(b, 2);
    return out;
  }

  function encLen(n) {
    const out = [];
    do {
      let d = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) d |= 0x80;
      out.push(d);
    } while (n > 0);
    return out;
  }

  function buildPacket(head, bodyParts) {
    const bodyLen = bodyParts.reduce((a, b) => a + b.length, 0);
    const rem = encLen(bodyLen);
    const pkt = new Uint8Array(1 + rem.length + bodyLen);
    pkt[0] = head;
    pkt.set(rem, 1);
    let o = 1 + rem.length;
    for (const p of bodyParts) { pkt.set(p, o); o += p.length; }
    return pkt;
  }

  function getRoom() {
    const p = new URLSearchParams(location.search);
    if (p.get('room')) return p.get('room').trim();
    try {
      let r = localStorage.getItem('sr-pear:room');
      if (!r) {
        r = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
        localStorage.setItem('sr-pear:room', r);
      }
      return r;
    } catch {
      return '';
    }
  }

  function createRelay({ room, onMessage, onStatus }) {
    let ws = null;
    let pingTimer = null;
    let retryTimer = null;
    let connected = false;
    let lastStateJson = null;
    let lastOverlayJson = null;

    function setSt(s) { if (onStatus) onStatus(s); }

    function sendPub(topic, payloadStr, retain) {
      if (!ws || ws.readyState !== 1 || !connected) return;
      ws.send(buildPacket(retain ? 0x31 : 0x30, [encStr(topic), te.encode(payloadStr)]));
    }

    function connect() {
      if (!room) return;
      clearTimeout(retryTimer);
      setSt('connecting');
      try {
        ws = new WebSocket(BROKER, 'mqtt');
        ws.binaryType = 'arraybuffer';
      } catch {
        setSt('error');
        retryTimer = setTimeout(connect, 4000);
        return;
      }

      ws.onopen = () => {
        const cid = 'sr_' + Math.random().toString(36).slice(2, 12);
        const vh = new Uint8Array([0, 4, 77, 81, 84, 84, 4, 2, 0, 60]);
        ws.send(buildPacket(0x10, [vh, encStr(cid)]));
      };

      ws.onmessage = ev => {
        const b = new Uint8Array(ev.data);
        let pos = 0;
        while (pos < b.length) {
          const head = b[pos++];
          let mult = 1, rem = 0, byte;
          do {
            if (pos >= b.length) return;
            byte = b[pos++];
            rem += (byte & 0x7f) * mult;
            mult *= 128;
          } while (byte & 0x80);
          const end = Math.min(b.length, pos + rem);
          const type = head & 0xf0;

          if (type === 0x20) {
            connected = true;
            setSt('connected');
            if (onMessage) {
              ws.send(buildPacket(0x82, [new Uint8Array([0, 1]), encStr(`sr-pear/${room}/#`), new Uint8Array([0])]));
            }
            if (lastStateJson) sendPub(`sr-pear/${room}/state`, lastStateJson, true);
            if (lastOverlayJson) sendPub(`sr-pear/${room}/overlay`, lastOverlayJson, true);
            clearInterval(pingTimer);
            pingTimer = setInterval(() => {
              if (ws && ws.readyState === 1) ws.send(new Uint8Array([0xc0, 0x00]));
            }, 45000);
          } else if (type === 0x30 && onMessage) {
            let p = pos;
            const tLen = (b[p] << 8) | b[p + 1];
            p += 2 + tLen;
            if (((head >> 1) & 3) > 0) p += 2;
            const json = td.decode(b.subarray(p, end));
            try { onMessage(JSON.parse(json)); } catch {}
          }
          pos = end;
        }
      };

      ws.onclose = () => {
        connected = false;
        clearInterval(pingTimer);
        setSt('disconnected');
        retryTimer = setTimeout(connect, 3000);
      };
      ws.onerror = () => {};
    }

    connect();

    return {
      publish(msg) {
        const json = JSON.stringify(msg);
        if (msg.type === 'state') {
          lastStateJson = json;
          sendPub(`sr-pear/${room}/state`, json, true);
        } else if (msg.type === 'overlay') {
          lastOverlayJson = json;
          sendPub(`sr-pear/${room}/overlay`, json, true);
        } else {
          sendPub(`sr-pear/${room}/events`, json, false);
        }
      }
    };
  }

  window.SrSync = { getRoom, createRelay };
})();
