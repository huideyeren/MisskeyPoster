import { createServer, type IncomingMessage } from 'node:http';
import { createNote, keywords, misskey, miToken, upload } from './misskey.mts';
import { download, imageUrl, ImageError } from './images.mts';
import { redirect, type beginAuthorization } from './oauth.mts';

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) return null;
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    // ASP.NET accepted both camelCase and PascalCase JSON properties.
    return Object.fromEntries(Object.entries(body).map(([key, value]) => [key.toLowerCase(), value]));
  } catch {
    return null;
  }
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

async function webhook(path: string, req: IncomingMessage) {
  const body = await readBody(req);
  if (!body || !nonempty(body.i)) return 400;
  const { i, text, noteid: noteId, reaction, mediaurl, mediaurls } = body;
  if (path === '/renote' || path === '/fav') {
    if (!nonempty(noteId)) return 400;
    if (path === '/renote') {
      await misskey(i, 'notes/create', { renoteId: noteId });
    } else {
      if (reaction != null && !nonempty(reaction)) return 400;
      await misskey(i, 'notes/reactions/create', { noteId, reaction: reaction ?? '❤️' });
    }
    return 200;
  }
  if (typeof text !== 'string' || (body.cw != null && typeof body.cw !== 'string')) return 400;
  let cw = body.cw ?? null;
  const files: string[] = [];
  if (path === '/postpict') {
    if (mediaurl != null && mediaurls != null) return 400;
    const values = mediaurls ?? [mediaurl];
    if (!Array.isArray(values) || values.length < 1 || values.length > 10) return 400;
    const urls = values.map(imageUrl);
    // Check alternate caller credentials before downloading any remote content.
    if (i !== miToken) {
      const account = await misskey(i, 'i');
      if (!(await account.json()).id) return 403;
    }
    cw = keywords.find(word => text.includes(word)) ?? cw;
    const signal = AbortSignal.timeout(90000);
    for (const url of urls) {
      const photo = await download(url, signal);
      files.push(await upload(i, photo, url, cw !== null));
    }
  }
  await createNote(i, text, cw, files);
  return 200;
}

const routes = new Set(['/posttext', '/postpict', '/renote', '/fav']);

export function serve(pending: () => ReturnType<typeof beginAuthorization> | undefined) {
  return createServer(async (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const url = URL.parse(req.url ?? '', redirect!);
    if (!url || url.origin !== redirect!.origin) return res.writeHead(400).end();
    const path = url.pathname.toLowerCase();
    if (path === '/' && req.method === 'GET') return res.end('Hello, World!');
    if (path === '/callback' && req.method === 'GET') {
      if (req.headers.host !== redirect!.host) return res.writeHead(400).end('Host が一致しません。');
      const auth = pending();
      if (!url.search) return res.end(auth ? '認証待ちです。post のログにあるXの認証URLを開いてください。' : '現在、認証待ちの要求はありません。');
      if (!auth) return res.writeHead(400).end('認証要求が無効です。');
      try {
        await auth.authorize(url);
        res.end('Xの認証情報を保存しました。このタブを閉じてください。');
      } catch {
        res.writeHead(400).end('認証できませんでした。post のログにある認証URLからやり直してください。');
      }
      return;
    }
    if (!routes.has(path)) return res.writeHead(404).end();
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end();
    try {
      res.writeHead(await webhook(path, req)).end();
    } catch (error) {
      if (error instanceof ImageError) return res.writeHead(error.status).end();
      console.error('Webhook failed', path, (error as { status?: number }).status ?? 'request error');
      res.writeHead(500).end();
    }
  });
}
