# webhook-relay

[![CI](https://github.com/NahidBarekati/webhook-relay/actions/workflows/ci.yml/badge.svg)](https://github.com/NahidBarekati/webhook-relay/actions/workflows/ci.yml)

Webhooks a receiver can trust and a sender does not lose. TypeScript, no dependencies.

A webhook that says "this payment is confirmed" is money. The receiver has to know it is genuine and not a copy of last week's message; the sender has to get it through a receiver that is down for a minute.

```mermaid
sequenceDiagram
  participant S as Sender
  participant R as Receiver
  S->>R: POST, id + signature(t1)
  R-->>S: 503
  Note over S: wait, with backoff and jitter
  S->>R: POST, same id + signature(t2)
  R->>R: verify signature and age, skip a known id
  R-->>S: 200
```

## Send

```ts
const outcome = await deliver({ id: 'evt_1', url, secret, body: JSON.stringify(event) });
if (!outcome.delivered) await deadLetters.save(event, outcome.attempts);
```

## Receive

```ts
const verdict = verify({
  secrets: [currentSecret, previousSecret],
  id: req.headers['x-webhook-id'],
  header: req.headers['x-webhook-signature'],
  body: rawBody, // exactly as it arrived, before JSON.parse
  now: Math.floor(Date.now() / 1000),
});
if (!verdict.ok) return res.writeHead(401).end();
```

## What it does

| Problem | Answer |
|---|---|
| Someone else posts to your URL | HMAC-SHA256 over id, time and raw body, compared in constant time |
| A captured message is sent again later | Refused after 5 minutes |
| A retry arrives after the first one worked | Same id on every attempt, so the receiver can skip it |
| The receiver is down | Exponential backoff with full jitter |
| The receiver says 400 or 401 | Not retried: it would say the same again |
| A redirect to somewhere else | Not followed |
| A URL that points into your own network (SSRF) | Only https to public addresses, checked at connect time |
| A secret that is empty by mistake | Secrets under 16 bytes are refused |
| Rotating the secret | Old and new are both accepted for a while |

## What you still have to do

- **Remember handled ids** (a unique column is enough). Within the 5 minutes, only that stops a repeat.
- **Keep failed deliveries** and send them again from a queue. `deliver` keeps nothing after it returns.
- **Know the limit of the URL check**: it blocks private address ranges. An outbound proxy or firewall rule is still the stronger control. `allowInternal: true` turns the check off.

## Run it

```bash
npm run demo   # a receiver that fails twice, and a sender that keeps trying
npm test
```

Needs Node.js 22.18 or later, which runs TypeScript directly.
