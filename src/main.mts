import { accessToken, AuthorizationRequired, beginAuthorization } from './oauth.mts';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import { serve } from '@hono/node-server';
import { createApp } from './server.mts';
import { host, miToken, keywords, request, misskey, createNote, upload } from './misskey.mts';

const stateFile = (process.env.DATA_DIR || '/data') + '/cursor.json';

/** Xの取得要求が401なら一度だけトークンを更新して再試行する。 */
async function xGet(path: string, query: Record<string, string>) {
  const base = 'https://api.x.com/2/' + path;
  const url = base + '?' + new URLSearchParams(query);
  const get = (token: string) => request(url, { headers: { authorization: 'Bearer ' + token } });
  const token = await accessToken();
  let response: Response;
  try {
    response = await get(token);
  } catch (error) {
    if ((error as { status?: number }).status !== 401) throw error;
    response = await get(await accessToken(true));
  }
  const result = await response.json();
  if (result.errors?.length) throw new Error('Incomplete X response for ' + path);
  return result;
}

type Media = { media_key: string, type: string, url?: string, alt_text?: string };
type Post = { id: string, created_at: string, text: string, note_tweet?: { text: string }, possibly_sensitive?: boolean,
  attachments?: { media_keys?: string[] } };
type Cursor = { user: string, destination: string, start: string, since?: string, sinceCreatedAt?: string };

/** 一時ファイルを置換し、転送位置の書きかけを防ぐ。 */
async function save(cursor: Cursor) {
  await writeFile(stateFile + '.tmp', JSON.stringify(cursor), { mode: 0o600, flush: true });
  await rename(stateFile + '.tmp', stateFile);
}

/** 写真を元の順番で添付し、本文末尾に元投稿へのリンクを加える。 */
async function forward(post: Post, media: Map<string, Media>) {
  let text = post.note_tweet?.text ?? post.text;
  const cw = keywords.find(word => text.includes(word)) ?? null;
  const files: string[] = [];
  const keys = post.attachments?.media_keys ?? [];
  if (keys.filter(key => media.get(key)?.type === 'photo').length > 10)
    throw new Error('More than 10 photos for ' + post.id);
  for (const key of keys) {
    const item = media.get(key);
    if (!item) throw new Error('Missing media for ' + post.id);
    if (item.type !== 'photo') continue;
    const url = new URL(item.url!);
    if (url.origin !== 'https://pbs.twimg.com') throw new Error('Unexpected photo source');
    const photo = await (await request(url)).blob();
    files.push(await upload(miToken, photo, url, Boolean(cw || post.possibly_sensitive), item.alt_text));
  }
  text += '\nhttps://x.com/i/web/status/' + post.id;
  const noteId = await createNote(miToken, text, cw, files);
  console.log('Forwarded', post.id, noteId);
}

/** 直近1時間の未転送分を古い順に処理し、成功ごとに位置を保存する。 */
async function poll(cursor: Cursor) {
  const cutoff = Math.max(Date.parse(cursor.start), Date.now() - 60 * 60 * 1000);
  const recentCursor = cursor.since && Date.parse(cursor.sinceCreatedAt ?? '') >= cutoff;
  // X accepts whole seconds. Check the exact millisecond boundary before forwarding.
  const startTime = new Date(cutoff).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const bounds: Record<string, string> = recentCursor && cursor.since
    ? { since_id: cursor.since } : { start_time: startTime };
  const query = { ...bounds,
    max_results: '100', exclude: 'retweets,replies', expansions: 'attachments.media_keys',
    'tweet.fields': 'attachments,note_tweet,possibly_sensitive,created_at', 'media.fields': 'type,url,alt_text' };
  const posts = new Map<string, Post>();
  const media = new Map<string, Media>();
  let page: string | undefined;
  do {
    const result = await xGet('users/' + cursor.user + '/tweets', { ...query, ...(page && { pagination_token: page }) });
    for (const post of result.data ?? []) posts.set(post.id, post);
    for (const item of result.includes?.media ?? []) media.set(item.media_key, item);
    page = result.meta?.next_token;
  } while (page);
  for (const post of [...posts.values()].sort((a,b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1)) {
    const createdAt = Date.parse(post.created_at);
    if (!Number.isFinite(createdAt)) throw new Error('Missing creation time for ' + post.id);
    if (createdAt < cutoff || (cursor.since && BigInt(post.id) <= BigInt(cursor.since))) continue;
    try {
      await forward(post, media);
    } catch (error) {
      console.error('Failed to forward X post', post.id);
      throw error;
    }
    const next = { ...cursor, since: post.id, sinceCreatedAt: post.created_at };
    await save(next);
    Object.assign(cursor, next);
  }
}

/** 転送元と転送先を確認し、同じアカウントの転送位置を復元する。 */
async function initialize(): Promise<Cursor> {
  const { data: user } = await xGet('users/me', { 'user.fields': 'protected' });
  if (!user?.id || user.protected !== false) throw new Error('A public X account is required');
  const { id: destinationId } = await (await misskey(miToken, 'i')).json();
  if (!destinationId) throw new Error('Missing Misskey account ID');
  const destination = host + '/' + destinationId;
  let cursor: Cursor;
  try {
    cursor = JSON.parse(await readFile(stateFile, 'utf8'));
    if (cursor.user !== user.id || cursor.destination !== destination || !Date.parse(cursor.start)
        || (cursor.since !== undefined && !/^\d+$/.test(cursor.since))) throw new Error('Invalid cursor or account changed');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    cursor = { user: user.id, destination, start: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') };
    await save(cursor);
  }
  console.log('Polling X account', user.id, 'for', destination);
  return cursor;
}

let cursor: Cursor | undefined;
let pending: ReturnType<typeof beginAuthorization> | undefined;
const app = createApp(() => pending);

/** 認証待ちの間もWebhookを受け付け、認証後に転送を再開する。 */
export async function runOnce() {
  let delay = 300000;
  try {
    cursor ??= await initialize();
    await poll(cursor);
  } catch (error) {
    if (error instanceof AuthorizationRequired) {
      cursor = undefined;
      pending = beginAuthorization();
      console.log(pending.instructions);
      await pending.completed;
      pending = undefined;
      return 0;
    }
    console.error(error instanceof Error ? error.message : 'Polling failed');
    delay = Math.max(delay, Number((error as { delay?: number }).delay) || 0);
  }
  return delay;
}


export { app };

if (import.meta.main) {
  serve({ fetch: app.fetch, port: 8080 }, () => console.log('Listening on port 8080'));
  while (true) await sleep(await runOnce());
}
