// Offline diagnosis knowledge base. Used as (a) fallback when no LLM key is configured,
// (b) grounding facts injected into the LLM prompt, (c) the MCP `explain_anomaly` tool.
// Output format (see .kiro/steering/diagnosis-format.md): what → why → fix (diff).

export const KB = {
  crc: {
    what: "Frame arrived complete but its CRC8 does not match the bytes.",
    why: [
      "Bit flips on the wire: long unshielded UART lines, missing common GND, motor/ESC noise coupling into RX.",
      "Baud-rate clock error > ~2% (e.g. 16 MHz AVR at 115200 has −3.5% error with U2X=0).",
      "Sender and receiver use different CRC polynomial/init value or compute CRC over different bytes.",
      "Buffer is modified by an ISR while it is being transmitted (no double-buffering).",
    ],
    fix: `- Serial.begin(115200);
+ Serial.begin(57600);          // or 250000/500000: 0% error on 16 MHz AVR
  ...
- memcpy(txBuf, sensorData, len);   // sensorData written by ISR
- sendFrame(txBuf, len);
+ noInterrupts();
+ memcpy(txBuf, (const void*)sensorData, len);  // atomic snapshot
+ interrupts();
+ sendFrame(txBuf, len);`,
  },
  seq_gap: {
    what: "Valid frames, but the SEQ counter skipped values — whole packets never arrived.",
    why: [
      "Device-side TX buffer full: Serial.write() drops or blocks when the 64-byte ring buffer is full.",
      "Main loop blocked (delay(), blocking I2C read, SD card write) so samples are produced but never sent.",
      "Host side: reader not draining fast enough, OS/USB-CDC buffer overflow.",
    ],
    fix: `- void loop() {
-   readSensor();
-   delay(100);                  // blocks everything, samples get skipped
-   sendFrame(buf, len);
- }
+ void loop() {
+   static uint32_t last = 0;
+   if (millis() - last >= 20) { // non-blocking scheduler
+     last += 20;
+     readSensor();
+     if (Serial.availableForWrite() >= FRAME_LEN) sendFrame(buf, len);
+     else droppedFrames++;      // make drops visible instead of silent
+   }
+ }`,
  },
  duplicate: {
    what: "The same SEQ arrived twice in a row.",
    why: ["Retransmission logic re-sends without the receiver deduplicating.", "seq++ placed in a code path that is skipped on some branches."],
    fix: `  sendFrame(buf, len);
- if (ok) seq++;
+ seq++;                          // increment unconditionally after every TX`,
  },
  truncated: {
    what: "A frame header announced N payload bytes but the next sync marker appeared earlier — bytes were lost mid-frame.",
    why: [
      "UART RX hardware FIFO / ring-buffer overrun on the receiving side (data arrives faster than it is read).",
      "Long interrupt-disabled sections (e.g. NeoPixel/WS2812 libraries, I2C in ISR) make the MCU miss RX interrupts.",
      "Sender reset mid-transmission (brown-out, watchdog) — check for repeated SEQ restarting at 0.",
    ],
    fix: `- #define SERIAL_RX_BUFFER_SIZE 64
+ #define SERIAL_RX_BUFFER_SIZE 256   // or use DMA + idle-line interrupt on STM32
  ...
- strip.show();                       // disables IRQs for ~30us per LED
+ if (!Serial.available()) strip.show(); // don't starve RX while bytes are pending`,
  },
  overflow: {
    what: "LEN byte is larger than the maximum allowed payload.",
    why: ["Corrupted LEN byte (noise) — parser would otherwise wait forever for a giant frame.", "Firmware writes past its buffer (missing bounds check) and sends stale memory."],
    fix: `- void sendFrame(const uint8_t* p, uint8_t len) {
+ void sendFrame(const uint8_t* p, uint8_t len) {
+   if (len > MAX_PAYLOAD) { errorCount++; return; }   // never emit oversized frames`,
  },
  jitter: {
    what: "Inter-packet interval spiked far above the median — the device stalled.",
    why: [
      "Blocking call in loop(): delay(), pulseIn(), Wire.requestFrom() on a stuck I2C bus, WiFi reconnect on ESP32.",
      "Higher-priority ISR / RTOS task starving the TX task.",
      "Host-side: USB latency timer (FTDI default 16 ms) or browser tab throttled in background.",
    ],
    fix: `- Wire.requestFrom(IMU_ADDR, 6);    // may hang forever if SDA is held low
+ Wire.setWireTimeout(3000, true);   // 3 ms timeout + auto-reset of the bus
+ Wire.requestFrom(IMU_ADDR, 6);
+ if (Wire.getWireTimeoutFlag()) { Wire.clearWireTimeoutFlag(); i2cErrors++; }`,
  },
  garbage: {
    what: "Bytes outside any valid frame.",
    why: [
      "Baud-rate mismatch between device and host (garbage looks like random 0x00–0x7F / 0xF0–0xFF).",
      "Debug Serial.print() text mixed into the binary stream on the same UART.",
      "Bootloader banner / reset noise when the port opens (Arduino auto-reset on DTR).",
    ],
    fix: `- Serial.println("debug: value=" + String(v));   // corrupts binary protocol
+ #ifdef DEBUG_TEXT
+ Serial1.println(v);    // send human logs on a separate UART
+ #endif`,
  },
};

export function diagnoseLocal(ctx) {
  const k = KB[ctx.anomaly?.kind] ?? KB.garbage;
  const extra = [];
  if (ctx.stats?.crc && ctx.stats?.truncated) extra.push("CRC errors together with truncated frames strongly point at an electrical/timing problem on the RX line rather than a logic bug.");
  if (ctx.stats?.seq_gap && ctx.stats?.jitter) extra.push("SEQ gaps coincide with jitter spikes → the device main loop is blocking; packets are skipped at the source, not lost on the wire.");
  if (ctx.firmware && /delay\s*\(/.test(ctx.firmware)) extra.push("Your firmware calls delay() — this is the prime suspect for stalls.");
  if (ctx.firmware && /Serial\.print/.test(ctx.firmware) && ctx.anomaly?.kind === "garbage") extra.push("Your firmware prints text on the same Serial port as the binary frames.");
  return {
    source: "local-rules",
    what: k.what + (ctx.anomaly?.message ? ` (${ctx.anomaly.message})` : ""),
    why: [...extra, ...k.why],
    fix: k.fix,
  };
}
