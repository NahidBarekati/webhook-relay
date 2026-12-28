import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'x-webhook-signature';
export const ID_HEADER = 'x-webhook-id';

export type Verdict =
  | { ok: true; id: string }
  | { ok: false; reason: 'malformed' | 'too-old' | 'bad-signature' };

const hmac = (secret: string, id: string, timestamp: number, body: string) =>
  createHmac('sha256', secret).update(`${id}.${timestamp}.${body}`).digest('hex');

/** The signature header of one delivery attempt. `seconds` is the time of this attempt. */
export function sign(secret: string, id: string, body: string, seconds: number): string {
  if (Buffer.byteLength(secret) < 16) throw new Error('The secret must be at least 16 bytes.');
  if (!id || id.includes('.')) throw new Error('An id is needed, without dots.');
  return `t=${seconds},v1=${hmac(secret, id, seconds, body)}`;
}

/**
 * Checks a received delivery. Pass the body exactly as it arrived, before any JSON parsing.
 * Several secrets can be valid at once, so a secret can be rotated without losing deliveries.
 */
export function verify(options: {
  secrets: string[];
  id: string | undefined;
  header: string | undefined;
  body: string;
  now: number;
  toleranceSeconds?: number;
}): Verdict {
  const { secrets, id, header, body, now, toleranceSeconds = 300 } = options;
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!id || id.includes('.') || !match) return { ok: false, reason: 'malformed' };

  const timestamp = Number(match[1]);
  const given = Buffer.from(match[2]!, 'hex');
  // An empty or short secret (a missing environment variable) must never verify anything.
  const genuine = secrets.filter((secret) => Buffer.byteLength(secret) >= 16).some((secret) => timingSafeEqual(given, Buffer.from(hmac(secret, id, timestamp, body), 'hex')));
  if (!genuine) return { ok: false, reason: 'bad-signature' };
  if (Math.abs(now - timestamp) > toleranceSeconds) return { ok: false, reason: 'too-old' };
  return { ok: true, id };
}
