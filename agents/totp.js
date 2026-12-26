// Codes from an authenticator app: TOTP (RFC 6238) with its usual settings, SHA-1, 6 digits, 30 seconds.
import crypto from 'node:crypto';

export const STEP_SECONDS = 30;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(bytes) {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    for (bits += 8; bits >= 5; bits -= 5) out += ALPHABET[(value >> (bits - 5)) & 31];
  }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

export function fromBase32(text) {
  let bits = 0, value = 0;
  const out = [];
  for (const letter of text) {
    value = ((value << 5) | ALPHABET.indexOf(letter)) & 0xfff;
    bits += 5;
    if (bits >= 8) { bits -= 8; out.push((value >> bits) & 255); }
  }
  return Buffer.from(out);
}

export function code(key, step, digits = 6) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', key).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

// the time step a code belongs to, one either side of now for a clock that drifts; null if it is none of them
export function stepOf(secret, given, now = Date.now()) {
  if (!/^\d{6}$/.test(given)) return null;
  const key = fromBase32(secret), current = Math.floor(now / 1000 / STEP_SECONDS);
  return [current, current - 1, current + 1].find((step) => crypto.timingSafeEqual(Buffer.from(code(key, step)), Buffer.from(given))) ?? null;
}

// what the QR code holds
export const otpauth = (secret, account) => `otpauth://totp/${encodeURIComponent(`Homebot:${account}`)}?secret=${secret}&issuer=Homebot`;
