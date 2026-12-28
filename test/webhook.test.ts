import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { backoff, deliver, ID_HEADER, sign, SIGNATURE_HEADER, verify } from '../src/index.ts';

const secret = 'test-secret-0123456789';
const body = '{"event":"payment.confirmed","amount":"0.015"}';
const header = sign(secret, 'evt_1', body, 1_000);
const check = (over: Partial<Parameters<typeof verify>[0]> = {}) =>
  verify({ secrets: [secret], id: 'evt_1', header, body, now: 1_000, ...over });

test('a genuine delivery is accepted', () => {
  assert.deepEqual(check(), { ok: true, id: 'evt_1' });
});

test('a changed body, id, time or secret is refused', () => {
  const bad = { ok: false, reason: 'bad-signature' };
  assert.deepEqual(check({ body: body.replace('0.015', '15') }), bad);
  assert.deepEqual(check({ id: 'evt_2' }), bad);
  assert.deepEqual(check({ header: header.replace('t=1000', 't=1001') }), bad);
  assert.deepEqual(check({ secrets: ['another-secret-0123456789'] }), bad);
});

test('an old message is refused even with a genuine signature', () => {
  assert.equal(check({ now: 1_300 }).ok, true);
  assert.deepEqual(check({ now: 1_301 }), { ok: false, reason: 'too-old' });
});

test('during rotation both secrets are accepted', () => {
  assert.equal(check({ secrets: ['new-secret-0123456789', secret] }).ok, true);
});

test('malformed headers are refused', () => {
  for (const bad of [undefined, '', 't=1000', 'v1=ab', `${header}0`]) {
    assert.deepEqual(check({ header: bad }), { ok: false, reason: 'malformed' });
  }
  assert.throws(() => sign(secret, 'a.b', body, 1));
});

test('the wait doubles up to a limit', () => {
  const waits = [1, 2, 3, 4, 10].map((n) => backoff(n, 100, 500, () => 1));
  assert.deepEqual(waits, [100, 200, 400, 500, 500]);
});

// A real receiver on this computer, which answers with the statuses it is given.
let statuses: number[] = [];
let received: { headers: IncomingHttpHeaders; body: string }[] = [];
const server = createServer((req, res) => {
  let data = '';
  req.on('data', (chunk) => (data += chunk));
  req.on('end', () => {
    received.push({ headers: req.headers, body: data });
    res.writeHead(statuses.shift() ?? 200).end();
  });
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
after(() => server.close());
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
const run = (answers: number[], maxAttempts = 4) => {
  statuses = answers;
  received = [];
  return deliver({ id: 'evt_1', url, body, secret }, { maxAttempts, allowInternal: true, sleep: async () => {} });
};

test('it retries server errors and the receiver can verify each attempt', async () => {
  const outcome = await run([500, 429, 200]);
  assert.equal(outcome.delivered, true);
  assert.deepEqual(outcome.attempts.map((a) => a.status), [500, 429, 200]);
  for (const request of received) {
    const verdict = verify({
      secrets: [secret],
      id: request.headers[ID_HEADER] as string,
      header: request.headers[SIGNATURE_HEADER] as string,
      body: request.body,
      now: Math.floor(Date.now() / 1000),
    });
    assert.equal(verdict.ok, true);
  }
});

test('a refusal that will not change is not retried', async () => {
  const outcome = await run([400]);
  assert.equal(outcome.delivered, false);
  assert.equal(received.length, 1);
});

test('a redirect is not followed', async () => {
  const outcome = await run([302]);
  assert.equal(outcome.delivered, false);
  assert.equal(received.length, 1);
});

test('it gives up after the last attempt', async () => {
  const outcome = await run([503, 503, 503], 3);
  assert.equal(outcome.delivered, false);
  assert.equal(outcome.attempts.length, 3);
});

test('a network error is an attempt too', async () => {
  const outcome = await deliver(
    { id: 'evt_1', url, body, secret },
    { maxAttempts: 2, sleep: async () => {}, transport: async () => { throw new Error('connection reset'); } },
  );
  assert.deepEqual(outcome.attempts.map((a) => a.error), ['connection reset', 'connection reset']);
});

test('by default it does not post into the local network', async () => {
  for (const target of [url, 'https://127.0.0.1/h', 'https://[::1]/h', 'https://localhost/h', 'https://169.254.169.254/']) {
    const outcome = await deliver({ id: 'evt_1', url: target, body, secret }, { maxAttempts: 1 });
    assert.match(outcome.attempts[0]!.error!, /not allowed|internal address/, target);
  }
});

test('a short secret signs nothing and verifies nothing', () => {
  assert.throws(() => sign('', 'evt_1', body, 1));
  assert.equal(check({ secrets: [''] }).ok, false);
});
