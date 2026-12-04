# 🧟 Frankenstein Serial Autopsy

**Kiroween 2026 · Category: Frankenstein** — stitches raw UART bytes, a binary protocol parser, real‑time anomaly detection and AI diagnosis into one browser console.

![screenshot](docs-screenshot.png)

When you debug microcontrollers, robots or sensors you juggle a serial monitor, a datasheet and your firmware while packets silently "break": bad CRCs, lost packets, frozen loops. Serial Autopsy reads the byte stream, parses frames, highlights the **phantom anomalies**, and performs an **AI Autopsy**: *what broke → why at the physical/protocol level → a patch for your firmware*.

## Features
- **3 interchangeable sources**: real device via **Web Serial API** (Chrome/Edge), **virtual device** with 6 failure scenarios (no hardware needed), or an uploaded dump (`.bin` or hex text).
- **Streaming binary parser** for `AA 55 [LEN] [SEQ] [PAYLOAD] [CRC8]`, independent of chunk boundaries.
- **Anomaly engine**: CRC errors, SEQ gaps (with lost-packet count), duplicates, truncated frames, oversize LEN, garbage bytes (baud mismatch / debug prints), jitter spikes (blocking code).
- **Live HEX/ASCII inspector** with highlighted bad bytes, interval chart with red spike markers.
- **AI Autopsy**: click any anomaly → context (bytes, 6 surrounding frames, stats, optional firmware) goes to `/api/autopsy` → Claude / OpenAI if a key is configured, otherwise a built‑in expert rule base. Always answers.
- **MCP server** `serial-protocol-analyzer` (zero deps): `crc8`, `decode_dump`, `build_frame`, `explain_anomaly`, `uart_baud_error`.

## Try it (judges)
Open the deployed URL → choose **Zombie mode** → **▶ Summon virtual device** → click any anomaly in the list. No login, no hardware.

## Run locally
```bash
npm run dev      # http://localhost:3000  (zero dependencies, Node ≥18)
npm test         # property-based tests (PBT_RUNS=10000 npm test for a deep run)
npm run mcp      # MCP server on stdio (already configured in .kiro/settings/mcp.json)
```
Optional env for LLM diagnosis: `ANTHROPIC_API_KEY` (and `ANTHROPIC_MODEL`) or `OPENAI_API_KEY`.

## Deploy
Vercel: import the repo, no build step (`vercel.json` serves `public/`, `api/autopsy.js` is a serverless function). Any static host works too — the UI falls back to offline rules when `/api` is missing.

## Real hardware
Flash `public/example-firmware.ino` (Arduino Nano + MPU‑6050) and click **Connect real device**. Note: this example intentionally contains bugs (`delay()`, text `Serial.println` mixed into the binary stream, 115200 baud on 16 MHz = −3.5 % error) — let the autopsy find them.

## Architecture
```
Web Serial ─┐
Virtual dev ├─► ReadableStream<Uint8Array> ─► FrameParser ─► events ─► UI (hex, chart, anomalies)
Dump file  ─┘                                  JitterDetector             │ click
                                                                          ▼
                                              /api/autopsy ─► LLM (grounded by KB) │ fallback: diagnose.js KB
MCP server (mcp/server.js) ─ reuses protocol.js + diagnose.js for Kiro / any MCP client
```
`public/js/protocol.js` is pure and shared by browser, MCP server and tests.

## How Kiro was used
See [KIRO.md](KIRO.md).

## License
MIT
