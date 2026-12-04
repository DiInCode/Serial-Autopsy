// Frankenstein Serial Autopsy — protocol core (pure, no DOM, shared by browser, MCP server and tests)
// Frame: 0xAA 0x55 [LEN] [SEQ] [PAYLOAD x LEN] [CRC8]
// CRC8: poly 0x07, init 0x00, computed over LEN, SEQ and PAYLOAD.

export const SYNC0 = 0xaa;
export const SYNC1 = 0x55;
export const MAX_PAYLOAD = 64;

const CRC_TABLE = (() => {
  const t = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let b = 0; b < 8; b++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
    t[i] = c;
  }
  return t;
})();

/** @param {Uint8Array|number[]} bytes */
export function crc8(bytes) {
  let c = 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff];
  return c;
}

/** Build a valid frame. */
export function encodeFrame(seq, payload) {
  const p = Uint8Array.from(payload);
  if (p.length > MAX_PAYLOAD) throw new RangeError(`payload > ${MAX_PAYLOAD}`);
  const body = new Uint8Array(2 + p.length);
  body[0] = p.length;
  body[1] = seq & 0xff;
  body.set(p, 2);
  const out = new Uint8Array(body.length + 3);
  out[0] = SYNC0;
  out[1] = SYNC1;
  out.set(body, 2);
  out[out.length - 1] = crc8(body);
  return out;
}

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");

export function parseHex(text) {
  const clean = String(text).replace(/0x/gi, "").replace(/[^0-9a-f]/gi, "");
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

/**
 * Streaming frame parser. Never throws on any input; every byte is either part of
 * a valid frame, part of a reported anomaly, or still buffered awaiting more data.
 */
export class FrameParser {
  constructor(opts = {}) {
    this.maxPayload = opts.maxPayload ?? MAX_PAYLOAD;
    this.buf = [];
    this.offset = 0; // absolute stream offset of buf[0]
    this.lastSeq = null;
  }

  /** @returns {Array<object>} events */
  push(chunk, t = 0) {
    const events = [];
    for (const b of chunk) this.buf.push(b & 0xff);
    let garbageStart = -1;
    const flushGarbage = (end) => {
      if (garbageStart >= 0) {
        events.push({ type: "anomaly", kind: "garbage", offset: this.offset + garbageStart, bytes: this.buf.slice(garbageStart, end), t,
          message: `${end - garbageStart} byte(s) outside any frame (noise, baud mismatch or lost sync)` });
        garbageStart = -1;
      }
    };
    let i = 0;
    while (i < this.buf.length) {
      if (this.buf[i] !== SYNC0) { if (garbageStart < 0) garbageStart = i; i++; continue; }
      if (i + 1 >= this.buf.length) break; // need more data
      if (this.buf[i + 1] !== SYNC1) { if (garbageStart < 0) garbageStart = i; i++; continue; }
      if (i + 4 >= this.buf.length) break;
      const len = this.buf[i + 2];
      if (len > this.maxPayload) {
        if (garbageStart < 0) garbageStart = i;
        events.push({ type: "anomaly", kind: "overflow", offset: this.offset + i, t, len,
          message: `LEN=${len} exceeds max ${this.maxPayload} — receiver buffer overflow or corrupted length byte` });
        i += 2; continue;
      }
      const total = len + 5;
      // Wait for the whole declared frame. Deciding "truncated" early is wrong because
      // AA 55 may legitimately appear inside a payload (found by PBT, seed 24812).
      if (i + total > this.buf.length) break;
      flushGarbage(i);
      const frame = this.buf.slice(i, i + total);
      const body = frame.slice(2, total - 1);
      const crc = frame[total - 1];
      const calc = crc8(body);
      const seq = frame[3];
      const payload = frame.slice(4, 4 + len);
      if (crc !== calc) {
        // Include the CRC position: if only the CRC byte was dropped, the next frame's
        // 0xAA lands exactly there (bug found by property-based test, seed 24303).
        const nextSync = this.findSync(i + 2, Math.min(i + total + 1, this.buf.length));
        if (nextSync < 0 && crc === SYNC0 && i + total === this.buf.length) break; // wait for next byte
        if (nextSync >= 0) {
          events.push({ type: "anomaly", kind: "truncated", offset: this.offset + i, bytes: this.buf.slice(i, nextSync), t,
            message: `frame cut short: new sync found inside frame — bytes dropped` });
          i = nextSync; continue;
        }
        events.push({ type: "anomaly", kind: "crc", offset: this.offset + i, bytes: frame, seq, t, expected: calc, got: crc,
          message: `CRC mismatch on SEQ ${seq}: expected 0x${hex2(calc)}, got 0x${hex2(crc)} (bit flip / noise / wrong polynomial)` });
        i += total; continue;
      }
      if (this.lastSeq !== null) {
        const expected = (this.lastSeq + 1) & 0xff;
        if (seq !== expected) {
          const lost = (seq - expected + 256) & 0xff;
          events.push({ type: "anomaly", kind: seq === this.lastSeq ? "duplicate" : "seq_gap", offset: this.offset + i, seq, t, expected, lost,
            message: seq === this.lastSeq ? `duplicate SEQ ${seq} (retransmit without ACK logic?)` : `SEQ jumped ${this.lastSeq} → ${seq}: ${lost} packet(s) lost` });
        }
      }
      this.lastSeq = seq;
      events.push({ type: "packet", offset: this.offset + i, seq, len, payload, bytes: frame, t });
      i += total;
    }
    flushGarbage(i);
    this.offset += i;
    this.buf = this.buf.slice(i);
    // Hard cap: never let the internal buffer grow without bound.
    if (this.buf.length > 4 * (this.maxPayload + 5)) {
      events.push({ type: "anomaly", kind: "garbage", offset: this.offset, bytes: this.buf.slice(), t, message: "parser buffer reset (no valid frame)" });
      this.offset += this.buf.length;
      this.buf = [];
    }
    return events;
  }

  /** End of stream: whatever is still buffered can never become a frame. */
  flush(t = 0) {
    if (!this.buf.length) return [];
    const startsLikeFrame = this.buf[0] === SYNC0;
    const e = { type: "anomaly", kind: startsLikeFrame ? "truncated" : "garbage", offset: this.offset, bytes: this.buf.slice(), t,
      message: startsLikeFrame ? `stream ended inside a frame (${this.buf.length} bytes) — device reset or cable unplugged?` : `${this.buf.length} trailing byte(s) outside any frame` };
    this.offset += this.buf.length;
    this.buf = [];
    return [e];
  }

  findSync(from, to) {
    for (let j = from; j + 1 < to; j++) if (this.buf[j] === SYNC0 && this.buf[j + 1] === SYNC1) return j;
    return -1;
  }
}

const hex2 = (n) => n.toString(16).padStart(2, "0").toUpperCase();

/** Jitter detector over packet arrival times. */
export class JitterDetector {
  constructor({ window = 20, factor = 3, minMs = 5 } = {}) {
    Object.assign(this, { window, factor, minMs });
    this.last = null;
    this.intervals = [];
  }
  /** @returns {object|null} anomaly */
  observe(t) {
    if (this.last === null) { this.last = t; return null; }
    const dt = t - this.last;
    this.last = t;
    let anomaly = null;
    if (this.intervals.length >= 5) {
      const sorted = [...this.intervals].sort((a, b) => a - b);
      const median = sorted[sorted.length >> 1];
      if (dt > Math.max(median * this.factor, median + this.minMs)) {
        anomaly = { type: "anomaly", kind: "jitter", t, dt, median,
          message: `inter-packet gap ${dt.toFixed(1)} ms vs median ${median.toFixed(1)} ms — blocking code / ISR starvation on the device?` };
      }
    }
    this.intervals.push(dt);
    if (this.intervals.length > this.window) this.intervals.shift();
    return anomaly;
  }
}

/** Analyse a whole capture offline: returns packets, anomalies and summary stats. */
export function analyze(bytes, times) {
  const p = new FrameParser();
  const j = new JitterDetector();
  const events = [];
  if (times && times.length) {
    // times: array of {t, bytes}
    for (const ch of times) for (const e of p.push(ch.bytes, ch.t)) {
      events.push(e);
      if (e.type === "packet") { const a = j.observe(e.t); if (a) events.push(a); }
    }
  } else events.push(...p.push(bytes, 0));
  events.push(...p.flush());
  const packets = events.filter((e) => e.type === "packet");
  const anomalies = events.filter((e) => e.type === "anomaly");
  const counts = {};
  for (const a of anomalies) counts[a.kind] = (counts[a.kind] || 0) + 1;
  return { packets: packets.length, anomalies, counts };
}
