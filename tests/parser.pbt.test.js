// Property-based tests for the frame parser and CRC8.
// Zero-dependency PBT: seeded generators + shrinking-free counterexample reporting (seed printed on failure).
import { test } from "node:test";
import assert from "node:assert/strict";
import { crc8, encodeFrame, FrameParser, analyze, parseHex, toHex, MAX_PAYLOAD } from "../public/js/protocol.js";
import { virtualDevice } from "../public/js/transport.js";

const RUNS = +(process.env.PBT_RUNS || 2000);
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
const bytes = (r, n) => Uint8Array.from({ length: n }, () => int(r, 0, 255));
function property(name, fn) {
  test(name, () => {
    for (let i = 0; i < RUNS; i++) {
      const seed = 0x5eed + i;
      try { fn(rng(seed)); } catch (e) { e.message = `[seed=${seed}] ${e.message}`; throw e; }
    }
  });
}
const feedChunked = (r, data) => {
  const p = new FrameParser(); const ev = []; let pos = 0;
  while (pos < data.length) { const n = int(r, 1, 12); ev.push(...p.push(data.slice(pos, pos + n), pos)); pos += n; }
  ev.push(...p.flush());
  return ev;
};

property("CRC8 detects every single-bit flip", (r) => {
  const d = bytes(r, int(r, 1, 40)); const c = crc8(d);
  const i = int(r, 0, d.length - 1); d[i] ^= 1 << int(r, 0, 7);
  assert.notEqual(crc8(d), c);
});

property("round-trip: any sequence of valid frames parses back exactly, regardless of chunking", (r) => {
  const frames = Array.from({ length: int(r, 1, 10) }, (_, k) => ({ seq: k, payload: bytes(r, int(r, 0, MAX_PAYLOAD)) }));
  const stream = Uint8Array.from(frames.flatMap((f) => [...encodeFrame(f.seq, f.payload)]));
  const ev = feedChunked(r, stream);
  const pk = ev.filter((e) => e.type === "packet");
  assert.equal(ev.filter((e) => e.type === "anomaly").length, 0);
  assert.equal(pk.length, frames.length);
  pk.forEach((p, k) => { assert.equal(p.seq, frames[k].seq); assert.deepEqual(Uint8Array.from(p.payload), frames[k].payload); });
});

property("parser never throws and never emits a packet with a wrong CRC on random garbage", (r) => {
  const ev = feedChunked(r, bytes(r, int(r, 0, 300)));
  for (const e of ev) if (e.type === "packet") assert.equal(crc8(e.bytes.slice(2, -1)), e.bytes.at(-1));
});

property("a corrupted payload byte is reported as an anomaly at the frame's offset, neighbours survive", (r) => {
  const n = int(r, 3, 8), bad = int(r, 1, n - 2);
  const frames = Array.from({ length: n }, (_, k) => encodeFrame(k, bytes(r, int(r, 1, 16))));
  const offset = frames.slice(0, bad).reduce((s, f) => s + f.length, 0);
  const f = frames[bad].slice(); f[4 + int(r, 0, f[2] - 1)] ^= 1 << int(r, 0, 7); frames[bad] = f;
  const ev = feedChunked(r, Uint8Array.from(frames.flatMap((x) => [...x])));
  const an = ev.filter((e) => e.type === "anomaly" && e.kind !== "seq_gap");
  assert.ok(an.length >= 1, "corruption must be detected");
  assert.equal(an[0].offset, offset, "anomaly must point at the corrupted frame");
  assert.ok(ev.filter((e) => e.type === "packet").length >= n - 2, "neighbouring frames must survive");
});

property("truncated frame (tail dropped) is detected and the parser re-synchronises within the next frames", (r) => {
  const a = encodeFrame(1, bytes(r, int(r, 4, 20)));
  const tail = [2, 3, 4].map((k) => encodeFrame(k, bytes(r, int(r, 1, 20))));
  const cut = a.slice(0, int(r, 4, a.length - 1));
  const ev = feedChunked(r, Uint8Array.from([...encodeFrame(0, [1]), ...cut, ...tail.flatMap((x) => [...x])]));
  // Known limitation surfaced by PBT (seed 24411): with CRC8 there is a 1/256 chance that the dropped
  // tail + next frame's bytes form a frame with a *valid* CRC. That is a protocol property, not a
  // parser bug — documented in README as the reason to move to CRC16 for production.
  const collision = ev.some((e) => e.type === "packet" && e.seq === 1 && toHex(e.bytes) !== toHex(a));
  if (collision) return;
  assert.ok(ev.some((e) => e.type === "anomaly"), "truncation must be reported");
  assert.equal(ev.filter((e) => e.type === "packet").at(-1).seq, 4, "parser must re-sync and deliver the final frame");
});

property("SEQ gaps report exactly the number of lost packets (mod 256)", (r) => {
  const s0 = int(r, 0, 255), skip = int(r, 1, 200);
  const data = Uint8Array.from([...encodeFrame(s0, [0]), ...encodeFrame((s0 + 1 + skip) & 0xff, [0])]);
  const gap = feedChunked(r, data).find((e) => e.kind === "seq_gap");
  assert.equal(gap.lost, skip);
});

property("every input byte is accounted for: packets + anomaly bytes + buffered tail == input length (no overflow case)", (r) => {
  const parts = [];
  for (let k = 0; k < int(r, 1, 6); k++) parts.push(...(r() < 0.6 ? encodeFrame(k, bytes(r, int(r, 0, 10))) : bytes(r, int(r, 1, 8)).map((b) => b & 0x7f)));
  const data = Uint8Array.from(parts);
  const p = new FrameParser(); const ev = [...p.push(data), ...p.flush()];
  const used = ev.reduce((s, e) => s + (e.kind === "overflow" || e.kind === "jitter" ? 0 : e.bytes?.length || 0), 0);
  assert.equal(used, data.length);
});

test("virtual 'healthy' device produces zero anomalies over 500 frames", () => {
  const g = virtualDevice("healthy", 1); const chunks = []; let n = 0;
  while (n < 1500) { chunks.push(...g.next().value.bytes); n++; }
  const r = analyze(Uint8Array.from(chunks));
  // only the capture's last, cut-off frame may be reported by flush()
  assert.equal(r.anomalies.filter((a) => !a.message.startsWith("stream ended")).length, 0);
  assert.ok(r.packets > 200);
});

test("virtual 'zombie' device triggers every anomaly family", () => {
  const g = virtualDevice("zombie", 7); const chunks = [];
  for (let i = 0; i < 4000; i++) chunks.push(...g.next().value.bytes);
  const r = analyze(Uint8Array.from(chunks));
  for (const k of ["crc", "seq_gap", "garbage"]) assert.ok(r.counts[k] > 0, `expected ${k}`);
  assert.ok((r.counts.truncated || 0) + (r.counts.crc || 0) > 0);
});

test("hex helpers round-trip", () => {
  const b = Uint8Array.from([0, 1, 0xaa, 0xff]);
  assert.deepEqual(parseHex(toHex(b)), b);
  assert.deepEqual(parseHex("0xAA,0x55"), Uint8Array.from([0xaa, 0x55]));
});
