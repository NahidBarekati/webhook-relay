// A receiver that fails twice, and a sender that keeps trying.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deliver, ID_HEADER, SIGNATURE_HEADER, verify } from '../src/index.ts';

const secret = 'demo-secret-0123456789';
let calls = 0;

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const verdict = verify({
      secrets: [secret],
      id: req.headers[ID_HEADER] as string,
      header: req.headers[SIGNATURE_HEADER] as string,
      body,
      now: Math.floor(Date.now() / 1000),
    });
    const status = !verdict.ok ? 401 : ++calls < 3 ? 503 : 200;
    console.log(`receiver: signature ${verdict.ok ? 'ok' : verdict.reason}, answering ${status}`);
    res.writeHead(status).end();
  });
});

await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
const outcome = await deliver({ id: 'evt_1', url, secret, body: '{"event":"payment.confirmed"}' }, { baseDelayMs: 200, allowInternal: true });
console.log(`sender: ${outcome.delivered ? 'delivered' : 'failed'} after ${outcome.attempts.length} attempts`);
server.close();
