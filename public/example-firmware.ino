// Example Arduino Nano firmware that streams IMU frames: AA 55 LEN SEQ PAYLOAD CRC8
#include <Wire.h>
#define IMU_ADDR 0x68
uint8_t seq = 0;
uint8_t buf[7];

uint8_t crc8(const uint8_t* d, uint8_t n) {
  uint8_t c = 0;
  while (n--) { c ^= *d++; for (uint8_t i = 0; i < 8; i++) c = (c & 0x80) ? (c << 1) ^ 0x07 : (c << 1); }
  return c;
}

void sendFrame(const uint8_t* p, uint8_t len) {
  uint8_t hdr[2] = {len, seq};
  uint8_t body[2 + 64];
  memcpy(body, hdr, 2); memcpy(body + 2, p, len);
  Serial.write(0xAA); Serial.write(0x55);
  Serial.write(body, len + 2);
  Serial.write(crc8(body, len + 2));
}

void setup() { Serial.begin(115200); Wire.begin(); }

void loop() {
  Wire.beginTransmission(IMU_ADDR); Wire.write(0x3B); Wire.endTransmission(false);
  Wire.requestFrom(IMU_ADDR, 6);
  for (int i = 0; i < 6; i++) buf[i] = Wire.read();
  buf[6] = 25;
  Serial.println("debug: frame ready");
  sendFrame(buf, 7);
  seq++;
  delay(100);
}
