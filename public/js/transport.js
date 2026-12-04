// Transport layer: real Web Serial or VirtualSerialStream — the rest of the app only sees
// a ReadableStream<Uint8Array>, so both sources are interchangeable.
import { encodeFrame } from "./protocol.js";

export async function openWebSerial(baudRate = 115200) {
  if (!("serial" in navigator)) throw new Error("Web Serial API is not available (use Chrome/Edge on desktop).");
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate });
  return { stream: port.readable, close: async () => { try { await port.close(); } catch {} } };
}

export const SCENARIOS = {
  healthy: "Healthy sensor stream (control sample)",
  noisy: "Noisy wire — random bit flips (CRC errors)",
  overflow: "RX FIFO overflow — bytes dropped mid-frame",
  starvation: "ISR starvation — blocking delay() causes gaps & lost SEQ",
  baud: "Baud-rate mismatch bursts — garbage bytes",
  zombie: "Zombie mode — everything at once 🧟",
};

/** Deterministic PRNG so demos are reproducible. */
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Builds the sequence of {delayMs, bytes} chunks a device in a given failure mode would emit. */
export function* virtualDevice(scenario = "healthy", seed = 42) {
  const rnd = mulberry32(seed);
  let seq = 0;
  let n = 0;
  const has = (s) => scenario === s || scenario === "zombie";
  while (true) {
    n++;
    // payload: fake IMU sample  ax ay az (int16 LE) + temperature
    const ax = Math.round(Math.sin(n / 10) * 1000), ay = Math.round(Math.cos(n / 13) * 800), az = 16384;
    const payload = [ax & 0xff, (ax >> 8) & 0xff, ay & 0xff, (ay >> 8) & 0xff, az & 0xff, (az >> 8) & 0xff, 25 + (n % 3)];
    let frame = encodeFrame(seq, payload);
    let delay = 20 + rnd() * 2;
    if (has("noisy") && rnd() < 0.08) { frame = frame.slice(); frame[4 + Math.floor(rnd() * 7)] ^= 1 << Math.floor(rnd() * 8); }
    if (has("overflow") && rnd() < 0.06) frame = frame.slice(0, 5 + Math.floor(rnd() * 5));
    if (has("starvation") && rnd() < 0.05) { const skip = 1 + Math.floor(rnd() * 4); seq = (seq + skip) & 0xff; delay += 80 + rnd() * 150; }
    if (has("baud") && rnd() < 0.05) {
      const junk = Array.from({ length: 3 + Math.floor(rnd() * 8) }, () => Math.floor(rnd() * 256) & 0x7f);
      yield { delayMs: 1, bytes: Uint8Array.from(junk) };
    }
    // Split into random chunk sizes like a real USB-CDC driver would.
    let pos = 0;
    while (pos < frame.length) {
      const sz = 1 + Math.floor(rnd() * frame.length);
      yield { delayMs: pos === 0 ? delay : 0, bytes: frame.slice(pos, pos + sz) };
      pos += sz;
    }
    seq = (seq + 1) & 0xff;
  }
}

/** ReadableStream that replays a virtual device in real time. */
export function virtualSerialStream(scenario, speed = 1) {
  const gen = virtualDevice(scenario, Date.now() & 0xffff);
  let cancelled = false;
  const stream = new ReadableStream({
    async pull(controller) {
      const { value } = gen.next();
      if (value.delayMs > 0) await new Promise((r) => setTimeout(r, value.delayMs / speed));
      if (!cancelled) controller.enqueue(value.bytes);
    },
    cancel() { cancelled = true; },
  });
  return { stream, close: async () => { cancelled = true; } };
}

/** Stream a static dump (uploaded file) as if it came from the wire. */
export function dumpStream(bytes, chunk = 16, delayMs = 5) {
  let pos = 0;
  const stream = new ReadableStream({
    async pull(c) {
      if (pos >= bytes.length) return c.close();
      await new Promise((r) => setTimeout(r, delayMs));
      c.enqueue(bytes.slice(pos, pos + chunk));
      pos += chunk;
    },
  });
  return { stream, close: async () => {} };
}
