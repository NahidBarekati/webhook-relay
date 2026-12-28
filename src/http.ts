import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

// Addresses a webhook must never reach: the host itself, private networks, cloud metadata.
const internal = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) internal.addSubnet(network, prefix, 'ipv4');

/** IPv6 is allowed only from the global unicast range, which leaves out loopback, link-local and mapped IPv4. */
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !internal.check(address, 'ipv4');
  return family === 6 && global6.check(address, 'ipv6') && !address.startsWith('2002:'); // 6to4 wraps IPv4
}

/** Checks the address at connect time, so a name that changes its answer (DNS rebinding) gains nothing. */
const publicOnly: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 4);
    if (!addresses.every((a) => isPublicAddress(a.address))) return callback(new Error('internal address'), '', 4);
    if (options.all) return (callback as (e: null, a: typeof addresses) => void)(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export interface Post {
  url: string;
  body: string;
  headers: Record<string, string>;
  timeoutMs: number;
  allowInternal: boolean;
}

/** Sends one POST and resolves with the status. Redirects are never followed. */
export type Transport = (post: Post) => Promise<number>;

export const post: Transport = ({ url: target, body, headers, timeoutMs, allowInternal }) =>
  new Promise((resolve, reject) => {
    const url = new URL(target);
    if (!allowInternal) {
      const host = url.hostname.replace(/^\[|\]$/g, '');
      // A literal address never goes through `lookup`, so it is checked here.
      if (url.protocol !== 'https:' || (isIP(host) && !isPublicAddress(host))) return reject(new Error('url not allowed'));
    }
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const request = send(url, {
      method: 'POST',
      headers: { ...headers, 'content-length': Buffer.byteLength(body) },
      lookup: allowInternal ? undefined : publicOnly,
      signal: AbortSignal.timeout(timeoutMs),
    }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    request.on('error', reject);
    request.end(body);
  });
