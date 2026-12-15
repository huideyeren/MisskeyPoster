import { registerDocs } from './docs.mts';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createNote, keywords, misskey, miToken, upload } from './misskey.mts';
import { download, imageUrl, ImageError } from './images.mts';
import { redirect, type beginAuthorization } from './oauth.mts';

/** 旧APIの項目名の大文字小文字を吸収し、JSONオブジェクトだけを返す。 */
async function readBody(c: Context) {
  try {
    const body = await c.req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    // ASP.NET accepted both camelCase and PascalCase JSON properties.
    return Object.fromEntries(Object.entries(body).map(([key, value]) => [key.toLowerCase(), value]));
  } catch {
    return null;
  }
}

/** 空白だけのトークンやIDを拒否する。 */
function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** 各操作に必要な項目を検証し、指定されたアカウントで実行する。 */
async function webhook(path: string, c: Context) {
  const body = await readBody(c);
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

type Pending = () => ReturnType<typeof beginAuthorization> | undefined;

/** 認証待ちの確認とXからの認可コード受信を扱う。 */
async function callback(c: Context, pending: Pending) {
  if (c.req.header('host') !== redirect!.host) return c.text('Host が一致しません。', 400);
  const auth = pending();
  const url = new URL(c.req.url);
  if (!url.search) return c.text(auth ? '認証待ちです。post のログにあるXの認証URLを開いてください。' : '現在、認証待ちの要求はありません。');
  if (!auth) return c.text('認証要求が無効です。', 400);
  try {
    // NPM terminates HTTPS. Use the registered origin for the token exchange.
    await auth.authorize(new URL(url.pathname + url.search, redirect!));
    return c.text('Xの認証情報を保存しました。このタブを閉じてください。');
  } catch {
    return c.text('認証できませんでした。post のログにある認証URLからやり直してください。', 400);
  }
}

/** HTTPの待ち受けから独立したHonoアプリを構築する。 */
export function createApp(pending: Pending) {
  const app = new Hono({ getPath: req => new URL(req.url).pathname.toLowerCase() });
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    await next();
  });
  registerDocs(app);
  app.get('/', c => c.text('Hello, World!'));
  app.get('/callback', c => callback(c, pending));
  const limit = bodyLimit({ maxSize: 1024 * 1024, onError: c => c.body(null, 400) });
  for (const path of ['/posttext', '/postpict', '/fav', '/renote']) {
    app.post(path, limit, async c => new Response(null, { status: await webhook(path, c) }));
    app.all(path, c => c.body(null, 405, { Allow: 'POST' }));
  }
  app.onError((error, c) => {
    if (error instanceof ImageError) return new Response(null, { status: error.status });
    console.error('Webhook failed', c.req.path, (error as { status?: number }).status ?? 'request error');
    return c.body(null, 500);
  });
  return app;
}
