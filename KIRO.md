# How Kiro was used

> ✏️ Draft — edit to reflect exactly what you did in Kiro before submitting.

## Spec-driven development (`.kiro/specs/`)
Three specs, each with `requirements.md` → `design.md` → `tasks.md`:
- **packet-framing** — frame format, chunk independence, "never throws", accountability of every byte (EARS-style requirements R1–R5).
- **anomaly-rules** — knowledge base per anomaly kind, cross-correlation rules, AI context contents, LLM output validation.
- **virtual-serial** — the fake device that makes the app demo-able without hardware, with the same stream interface as Web Serial.

The specs turned "detect weird serial stuff" into testable statements (e.g. *"every input byte is part of exactly one packet or anomaly"*), which became properties directly.

## Property-based testing
`tests/parser.pbt.test.js` — a zero-dependency PBT harness (seeded generators, seed printed on failure), 7 properties × up to 10,000 runs:
CRC8 catches every single-bit flip · round-trip under random chunking · never throws on random garbage · corruption is reported at the exact frame offset · re-sync after truncation · exact lost-packet count across SEQ wrap-around · every byte accounted for.

**PBT found real bugs unit tests would have missed:**
1. *Seed 24303* — when only the CRC byte was dropped, the next frame's `0xAA` landed in the CRC position and the next frame was lost. Fix: include the CRC position in the re-sync search.
2. *Seed 24812* — `AA 55` inside a valid payload was mis-reported as truncation while the frame was still arriving. Fix: never decide truncation before the declared length has arrived.
3. *Seed 24411* — a dropped tail + next frame produced a frame with a **valid** CRC8 (1/256 collision). Not a parser bug but a protocol limit → documented, recommendation to use CRC16.

## Steering (`.kiro/steering/`)
- `product.md` (always) — audience, "zero-setup for judges" constraint.
- `tech.md` (always) — bytes only as `Uint8Array`, pure parser, no blocking the UI thread, bounded buffers/DOM.
- `diagnosis-format.md` (fileMatch on `api/**`, `diagnose.js`, `mcp/**`) — the what → why → diff format, with mandatory local fallback.

## Agent hooks (`.kiro/hooks/`)
- **Run parser property tests** — on edits to parser/transport/tests: run `npm run test:quick`, reproduce failing seed, fix the parser.
- **Byte-safety & UI-thread review** — on edits to `app.js`/`transport.js`: check against steering rules.
- **Keep diagnosis KB and MCP in sync** — when a new anomaly kind appears, ensure KB, MCP tool and spec cover it.

## MCP
`mcp/server.js` (`serial-protocol-analyzer`, registered in `.kiro/settings/mcp.json`) lets the Kiro agent compute CRC8, decode real hex dumps, build test frames and compute UART baud error while writing firmware or tests — e.g. it confirmed that 115200 baud on a 16 MHz AVR has −3.55 % error (unsafe), which went into the knowledge base.
