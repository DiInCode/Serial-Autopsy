import { FrameParser, JitterDetector, toHex, parseHex } from "./protocol.js";
import { openWebSerial, virtualSerialStream, dumpStream, SCENARIOS } from "./transport.js";
import { diagnoseLocal } from "./diagnose.js";

const $ = (id) => document.getElementById(id);
const MAX_ROWS = 400, MAX_ANOM = 200;

let source = null, reader = null, running = false;
let parser, jitter, stats, intervals, anomalies, recentRows, pktTimes, selected;

for (const [k, v] of Object.entries(SCENARIOS)) $("scenario").append(new Option(v, k));
$("scenario").value = "zombie";

function reset() {
  parser = new FrameParser();
  jitter = new JitterDetector();
  stats = { packets: 0, crc: 0, seq_gap: 0, truncated: 0, jitter: 0, garbage: 0, overflow: 0, duplicate: 0, lost: 0 };
  intervals = []; anomalies = []; recentRows = []; pktTimes = []; selected = null;
  $("hex").textContent = ""; $("anomalies").textContent = "";
}

async function run(src, label) {
  await stop();
  reset();
  source = src; running = true;
  $("status").textContent = `streaming: ${label}`;
  reader = src.stream.getReader();
  const t0 = performance.now();
  let lastT = 0;
  try {
    while (running) {
      const { value, done } = await reader.read();
      if (done) { handle(parser.flush(lastT)); break; }
      const t = performance.now() - t0;
      // Virtual stream runs faster than real-time; rescale timestamps back to device time.
      const tt = src.speed ? t * src.speed : t;
      lastT = tt;
      handle(parser.push(value, tt));
    }
  } catch (e) { $("status").textContent = "error: " + e.message; }
  if (running) $("status").textContent = `finished (${stats.packets} packets)`;
  running = false;
  render();
  void lastT;
}

function handle(events) {
  for (const e of events) {
    if (e.type === "packet") {
      stats.packets++;
      pktTimes.push(e.t); if (pktTimes.length > 200) pktTimes.shift();
      const a = jitter.observe(e.t);
      if (jitter.intervals.length) { intervals.push(jitter.intervals.at(-1)); if (intervals.length > 150) intervals.shift(); }
      addRow(e, "ok", `SEQ ${e.seq}`);
      if (a) addAnomaly(a);
    } else addAnomaly(e);
  }
  scheduleRender();
}

function addAnomaly(a) {
  stats[a.kind] = (stats[a.kind] || 0) + 1;
  if (a.kind === "seq_gap") stats.lost += a.lost;
  a.id = anomalies.length ? anomalies.at(-1).id + 1 : 1;
  a.context = recentRows.slice(-6).map((r) => r.hex);
  anomalies.push(a); if (anomalies.length > MAX_ANOM) anomalies.shift();
  if (a.bytes) addRow(a, a.kind === "jitter" ? "warn" : "bad", a.kind.toUpperCase());
  const li = document.createElement("li");
  li.className = a.kind;
  li.innerHTML = `<b>${a.kind}</b>${escapeHtml(a.message)}`;
  li.onclick = () => { document.querySelectorAll(".anomalies li.sel").forEach((x) => x.classList.remove("sel")); li.classList.add("sel"); autopsy(a); };
  $("anomalies").prepend(li);
  while ($("anomalies").children.length > MAX_ANOM) $("anomalies").lastChild.remove();
}

function addRow(e, cls, note) {
  const hex = toHex(e.bytes);
  const asc = Array.from(e.bytes, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : "·")).join("");
  recentRows.push({ hex: `${note}: ${hex}` }); if (recentRows.length > 50) recentRows.shift();
  const row = document.createElement("div");
  row.className = "row " + cls;
  row.innerHTML = `<span class="off">${String(e.offset ?? 0).padStart(7, "0")}</span><span class="hx">${hex}</span><span class="asc">${escapeHtml(asc)}</span><span class="off">${note}</span>`;
  const hv = $("hex");
  const stick = hv.scrollTop + hv.clientHeight >= hv.scrollHeight - 20;
  hv.append(row);
  while (hv.children.length > MAX_ROWS) hv.firstChild.remove();
  if (stick) hv.scrollTop = hv.scrollHeight;
}

let pending = false;
function scheduleRender() { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; render(); }); } }

function render() {
  $("sPackets").textContent = stats.packets;
  $("sCrc").textContent = stats.crc;
  $("sGap").textContent = stats.lost;
  $("sTrunc").textContent = stats.truncated + stats.overflow;
  $("sJitter").textContent = stats.jitter;
  $("sGarbage").textContent = stats.garbage;
  if (pktTimes.length > 2) {
    const span = (pktTimes.at(-1) - pktTimes[0]) / 1000;
    $("sRate").textContent = span > 0 ? ((pktTimes.length - 1) / span).toFixed(1) : "0";
  }
  drawChart();
}

function drawChart() {
  const c = $("chart"), g = c.getContext("2d");
  const W = (c.width = c.clientWidth * devicePixelRatio), H = (c.height = 180 * devicePixelRatio);
  g.clearRect(0, 0, W, H);
  if (intervals.length < 2) return;
  const max = Math.max(60, ...intervals) * 1.1;
  g.strokeStyle = "#2c2338"; g.lineWidth = 1;
  for (let v = 0; v < max; v += 50) { const y = H - (v / max) * H; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.fillStyle = "#5f5470"; g.font = `${10 * devicePixelRatio}px monospace`; g.fillText(v + "ms", 4, y - 2); }
  g.strokeStyle = "#8bd450"; g.lineWidth = 1.5 * devicePixelRatio; g.beginPath();
  intervals.forEach((v, i) => { const x = (i / 149) * W, y = H - (v / max) * H; i ? g.lineTo(x, y) : g.moveTo(x, y); });
  g.stroke();
  const sorted = [...intervals].sort((a, b) => a - b), med = sorted[sorted.length >> 1];
  intervals.forEach((v, i) => { if (v > Math.max(med * 3, med + 5)) { g.fillStyle = "#ff4d6d"; g.beginPath(); g.arc((i / 149) * W, H - (v / max) * H, 4 * devicePixelRatio, 0, 7); g.fill(); } });
}

async function autopsy(a) {
  selected = a;
  const out = $("autopsy");
  out.innerHTML = "🧠 Dissecting…";
  const ctx = {
    anomaly: { kind: a.kind, message: a.message, seq: a.seq, expected: a.expected, got: a.got, lost: a.lost, dt: a.dt, median: a.median, bytes: a.bytes ? toHex(a.bytes) : undefined },
    surrounding: a.context,
    stats: { ...stats },
    frameFormat: "AA 55 [LEN] [SEQ] [PAYLOAD] [CRC8 poly 0x07 over LEN..PAYLOAD]",
    firmware: $("firmware").value.slice(0, 6000),
  };
  let d;
  try {
    const r = await fetch("/api/autopsy", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ctx) });
    if (!r.ok) throw new Error(r.status);
    d = await r.json();
  } catch { d = diagnoseLocal(ctx); }
  if (selected !== a) return;
  out.innerHTML = `
    <div class="src">engine: ${escapeHtml(d.source)}${a.bytes ? ` · bytes: <code>${toHex(a.bytes)}</code>` : ""}</div>
    <h3>💀 What broke</h3><p>${escapeHtml(d.what)}</p>
    <h3>⚡ Why (physical / protocol level)</h3><ul>${d.why.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>
    <h3>🩹 Suggested firmware patch</h3><pre>${escapeHtml(d.fix)}</pre>`;
}

async function stop() {
  running = false;
  try { await reader?.cancel(); } catch {}
  try { await source?.close(); } catch {}
  reader = null; source = null;
}

$("startVirtual").onclick = () => {
  const speed = +$("speed").value;
  const s = virtualSerialStream($("scenario").value, speed); s.speed = speed;
  run(s, "virtual · " + $("scenario").value);
};
$("startSerial").onclick = async () => {
  try { run(await openWebSerial(+$("baud").value), "Web Serial"); } catch (e) { $("status").textContent = e.message; }
};
$("dump").onchange = async (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  const buf = new Uint8Array(await f.arrayBuffer());
  const looksText = buf.slice(0, 200).every((b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127));
  run(dumpStream(looksText ? parseHex(new TextDecoder().decode(buf)) : buf), "dump · " + f.name);
};
$("stop").onclick = async () => { await stop(); $("status").textContent = "stopped"; };
$("loadExample").onclick = async () => { $("firmware").value = await (await fetch("example-firmware.ino")).text(); };

function escapeHtml(s) { return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }
reset();
