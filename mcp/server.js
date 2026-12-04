#!/usr/bin/env node
// serial-protocol-analyzer — zero-dependency MCP server (stdio, JSON-RPC 2.0).
// Gives Kiro (or any MCP client) tools to compute CRC8, decode frames from hex dumps,
// explain anomalies and check UART baud-rate error.
import { crc8, parseHex, toHex, analyze, encodeFrame } from "../public/js/protocol.js";
import { diagnoseLocal } from "../public/js/diagnose.js";
import { createInterface } from "node:readline";

const TOOLS = [
  { name: "crc8", description: "Compute CRC8 (poly 0x07, init 0) of a hex byte string.",
    inputSchema: { type: "object", properties: { hex: { type: "string" } }, required: ["hex"] },
    run: ({ hex }) => { const c = crc8(parseHex(hex)); return { crc8: "0x" + c.toString(16).padStart(2, "0").toUpperCase() }; } },
  { name: "decode_dump", description: "Parse a hex dump of the AA 55 LEN SEQ PAYLOAD CRC8 protocol and report packets and anomalies (CRC, SEQ gaps, truncation, garbage).",
    inputSchema: { type: "object", properties: { hex: { type: "string" } }, required: ["hex"] },
    run: ({ hex }) => { const r = analyze(parseHex(hex)); return { packets: r.packets, counts: r.counts, anomalies: r.anomalies.slice(0, 50).map((a) => ({ kind: a.kind, offset: a.offset, message: a.message, bytes: a.bytes && toHex(a.bytes) })) }; } },
  { name: "build_frame", description: "Build a valid frame for given SEQ and payload hex (useful for writing tests or firmware fixtures).",
    inputSchema: { type: "object", properties: { seq: { type: "integer" }, payload: { type: "string" } }, required: ["seq", "payload"] },
    run: ({ seq, payload }) => ({ frame: toHex(encodeFrame(seq, parseHex(payload))) }) },
  { name: "explain_anomaly", description: "Explain an anomaly kind (crc, seq_gap, duplicate, truncated, overflow, jitter, garbage) with root causes and firmware fix.",
    inputSchema: { type: "object", properties: { kind: { type: "string" }, firmware: { type: "string" } }, required: ["kind"] },
    run: ({ kind, firmware }) => diagnoseLocal({ anomaly: { kind }, firmware }) },
  { name: "uart_baud_error", description: "Compute actual baud and % error for an AVR-style UART given CPU clock and target baud (normal and U2X modes).",
    inputSchema: { type: "object", properties: { f_cpu: { type: "number" }, baud: { type: "number" } }, required: ["f_cpu", "baud"] },
    run: ({ f_cpu, baud }) => {
      const mode = (div) => { const ubrr = Math.max(0, Math.round(f_cpu / (div * baud)) - 1); const actual = f_cpu / (div * (ubrr + 1)); return { ubrr, actual: Math.round(actual), errorPct: +(((actual - baud) / baud) * 100).toFixed(2) }; };
      const n = mode(16), d = mode(8);
      return { normal: n, u2x: d, verdict: Math.min(Math.abs(n.errorPct), Math.abs(d.errorPct)) > 2 ? "UNSAFE (>2% error) — expect CRC errors" : "OK" };
    } },
];

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "serial-protocol-analyzer", version: "1.0.0" } } });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS.map(({ run, ...t }) => t) } });
  if (method === "tools/call") {
    const t = TOOLS.find((x) => x.name === params?.name);
    if (!t) return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unknown tool" } });
    try { return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(t.run(params.arguments || {}), null, 2) }] } }); }
    catch (e) { return send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: e.message }] } }); }
  }
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (id !== undefined && !method?.startsWith("notifications/")) send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
});
