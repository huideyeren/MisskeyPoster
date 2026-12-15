import { lookup } from 'node:dns/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { BlockList } from 'node:net';

const privateRanges = new BlockList();
for (const range of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8',
  '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3']) {
  const [address, bits] = range.split('/');
  privateRanges.addSubnet(address, Number(bits));
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
privateRanges.addSubnet('2002::', 16, 'ipv6');
privateRanges.addSubnet('2001::', 32, 'ipv6');
privateRanges.addSubnet('2001:db8::', 32, 'ipv6');

export class ImageError extends Error {
  constructor(publicStatus: number) {
    super('Image download failed');
    this.status = publicStatus;
  }
  status: number;
}

/** 認証情報を含まないHTTP(S)の画像URLだけを受け付ける。 */
export function imageUrl(value: unknown) {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new ImageError(400);
  return url;
}

/** 転送先ごとに接続先IPを検査し、容量を制限して画像を取得する。 */
export async function download(url: URL, signal: AbortSignal): Promise<Blob> {
  for (let redirects = 0; redirects <= 5; redirects++) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const { address, family } = await lookup(host, { order: 'ipv4first' });
    const blocked = family === 4 ? privateRanges.check(address)
      : !globalV6.check(address, 'ipv6') || privateRanges.check(address, 'ipv6');
    if (blocked) throw new ImageError(400);
    // Pin the checked address while retaining the original Host header and TLS name.
    const get = url.protocol === 'https:' ? httpsGet : httpGet;
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(url, {
        signal, agent: false, family, autoSelectFamily: false,
        lookup: (_name, _options, done) => done(null, address, family)
      }, resolve).on('error', reject);
    });
    const status = response.statusCode;
    if (status !== 200) {
      response.destroy();
      if (status && [301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        url = imageUrl(URL.parse(response.headers.location, url)?.href);
        continue;
      }
      throw new ImageError(404);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) throw new ImageError(413);
      chunks.push(chunk);
    }
    return new Blob(chunks, { type: response.headers['content-type'] });
  }
  throw new ImageError(400);
}
