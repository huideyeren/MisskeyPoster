import { createHmac, randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('Missing ' + name);
  return value;
}
const key = required('X_API_KEY');
const secret = required('X_API_SECRET');
const token = required('X_ACCESS_TOKEN');
const tokenSecret = required('X_ACCESS_TOKEN_SECRET');
const host = required('MISSKEY_HOST');
if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host)) throw new Error('Invalid MISSKEY_HOST');
const miToken = required('MISSKEY_TOKEN');
const keywords = (process.env.SENSITIVE_KEYWORD ?? 'お清楚ふぉと')
  .split(',').map(word => word.trim()).filter(Boolean);
const stateFile = '/data/cursor.json';
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g,
  c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

async function request(url: string | URL, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(90000) });
  if (!response.ok) {
    const error = new Error(new URL(url).pathname + ' HTTP ' + response.status);
    const reset = Number(response.headers.get('x-rate-limit-reset')) * 1000;
    const retry = Number(response.headers.get('retry-after')) * 1000;
    if (response.status === 429) throw Object.assign(error, { delay: Math.max(reset - Date.now(), retry) });
    throw error;
  }
  return response;
}

async function xGet(path: string, query: Record<string, string>) {
  const base = 'https://api.x.com/2/' + path;
  const oauth: Record<string, string> = {
    oauth_consumer_key: key, oauth_token: token, oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_nonce: randomBytes(16).toString('hex'),
    oauth_version: '1.0'
  };
  const params = Object.entries({ ...query, ...oauth }).map(([k,v]) => encode(k) + '=' + encode(v)).sort().join('&');
  oauth.oauth_signature = createHmac('sha1', encode(secret) + '&' + encode(tokenSecret))
    .update(['GET', encode(base), encode(params)].join('&')).digest('base64');
  const authorization = 'OAuth ' + Object.entries(oauth).map(([k,v]) => k + '="' + encode(v) + '"').join(', ');
  const result = await (await request(base + '?' + new URLSearchParams(query), { headers: { authorization } })).json();
  if (result.errors?.length) throw new Error('Incomplete X response for ' + path);
  return result;
}

type Media = { media_key: string, type: string, url?: string, alt_text?: string };
type Post = { id: string, created_at: string, text: string, note_tweet?: { text: string }, possibly_sensitive?: boolean,
  attachments?: { media_keys?: string[] } };
type Cursor = { user: string, destination: string, start: string, since?: string, sinceCreatedAt?: string };

async function save(cursor: Cursor) {
  await writeFile(stateFile + '.tmp', JSON.stringify(cursor), { mode: 0o600, flush: true });
  await rename(stateFile + '.tmp', stateFile);
}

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
    const form = new FormData();
    form.set('i', miToken);
    form.set('isSensitive', String(Boolean(cw || post.possibly_sensitive)));
    if (item.alt_text) form.set('comment', item.alt_text);
    form.set('file', photo, url.pathname.split('/').pop() || 'photo');
    const file = await (await request('https://' + host + '/api/drive/files/create', { method: 'POST', body: form })).json();
    if (!file.id) throw new Error('Missing Misskey file ID');
    files.push(file.id);
  }
  text += '\nhttps://x.com/i/web/status/' + post.id;
  const note = await (await request('https://' + host + '/api/notes/create', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ i: miToken, text, cw, visibility: cw ? 'home' : 'public', fileIds: files })
  })).json();
  if (!note.createdNote?.id) throw new Error('Missing Misskey note ID');
  console.log('Forwarded', post.id, note.createdNote.id);
}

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
    await forward(post, media);
    const next = { ...cursor, since: post.id, sinceCreatedAt: post.created_at };
    await save(next);
    Object.assign(cursor, next);
  }
}

const { data: user } = await xGet('users/me', { 'user.fields': 'protected' });
if (!user?.id || user.protected !== false) throw new Error('A public X account is required');
const { id: destinationId } = await (await request('https://' + host + '/api/i', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ i: miToken })
})).json();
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
while (true) {
  let delay = 300000;
  try { await poll(cursor); }
  catch (error) {
    console.error(error instanceof Error ? error.message : 'Polling failed');
    delay = Math.max(delay, Number((error as { delay?: number }).delay) || 0);
  }
  await sleep(delay);
}
