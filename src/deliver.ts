import { post, type Transport } from './http.ts';
import { ID_HEADER, sign, SIGNATURE_HEADER } from './signature.ts';

export interface Delivery {
  /** Stays the same across attempts: the receiver uses it to ignore repeats. */
  id: string;
  url: string;
  body: string;
  secret: string;
}

export interface Attempt {
  number: number;
  /** The HTTP status, or nothing when no answer came (network error or timeout). */
  status?: number;
  error?: string;
}

export interface Outcome {
  delivered: boolean;
  attempts: Attempt[];
}

export interface Options {
  maxAttempts?: number;
  timeoutMs?: number;
  /** The wait before the second attempt; it doubles each time. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Allow http and private addresses. Only for a receiver you run yourself. Default: false. */
  allowInternal?: boolean;
  transport?: Transport;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  random?: () => number;
}

/** 408, 429 and server errors can succeed later. Any other refusal will be refused again. */
const worthRetrying = (status: number) => status === 408 || status === 429 || status >= 500;

/** "Full jitter": a random wait up to the doubled delay, so failed receivers are not hit all at once. */
export const backoff = (attempt: number, base: number, max: number, random: () => number) =>
  Math.round(random() * Math.min(max, base * 2 ** (attempt - 1)));

export async function deliver(delivery: Delivery, options: Options = {}): Promise<Outcome> {
  const {
    maxAttempts = 6, timeoutMs = 10_000, baseDelayMs = 1_000, maxDelayMs = 60_000,
    transport = post, allowInternal = false, now = Date.now, random = Math.random,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = options;
  const attempts: Attempt[] = [];

  for (let number = 1; number <= maxAttempts; number++) {
    let retry = true;
    try {
      const status = await transport({
        url: delivery.url,
        body: delivery.body,
        headers: {
          'content-type': 'application/json',
          [ID_HEADER]: delivery.id,
          // Signed per attempt: a late retry must not look like an old, replayed message.
          [SIGNATURE_HEADER]: sign(delivery.secret, delivery.id, delivery.body, Math.floor(now() / 1000)),
        },
        timeoutMs,
        allowInternal,
      });
      attempts.push({ number, status });
      if (status >= 200 && status < 300) return { delivered: true, attempts };
      retry = worthRetrying(status);
    } catch (error) {
      attempts.push({ number, error: error instanceof Error ? error.message : String(error) });
    }
    if (!retry || number === maxAttempts) break;
    await sleep(backoff(number, baseDelayMs, maxDelayMs, random));
  }
  // The caller keeps what failed (a dead-letter table) so it can be looked at and sent again.
  return { delivered: false, attempts };
}
