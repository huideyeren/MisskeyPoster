import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const dir = await mkdtemp(join(tmpdir(), 'misskeyposter-'));
after(() => rm(dir, { recursive: true, force: true }));
Object.assign(process.env, {
  DATA_DIR: dir, X_CLIENT_ID: 'test', X_CLIENT_SECRET: '',
  X_REDIRECT_URI: 'https://post.example.org/callback',
  MISSKEY_HOST: 'example.org', MISSKEY_TOKEN: 'bot', SENSITIVE_KEYWORD: '注意,写真'
});
const { app, runOnce } = await import('../src/main.mts');
const notes = [];
const files = [];

/** 外部へのリクエストを記録し、想定外の通信を失敗させる。 */
beforeEach(t => {
  notes.length = files.length = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    if (path === '/api/drive/files/create') {
      files.push(options.body);
      return Response.json({ id: String(files.length) });
    }
    if (path === '/api/notes/create' || path === '/api/notes/reactions/create') {
      notes.push(JSON.parse(options.body));
      return Response.json({ createdNote: { id: 'note' } });
    }
    if (path === '/2/oauth2/token') return Response.json({ access_token: 'x', refresh_token: 'r', expires_in: 7200 });
    if (path === '/2/users/me') return Response.json({ data: { id: '123', protected: false } });
    if (path === '/api/i') return Response.json({ id: 'dest' });
    if (path === '/2/users/123/tweets') {
      const created_at = new Date().toISOString();
      const media = ['a', 'b'].map(key => ({ media_key: key, type: 'photo', url: 'https://pbs.twimg.com/' + key }));
      return Response.json({ includes: { media }, data: [
        { id: '3', created_at, text: '写真 注意', attachments: { media_keys: ['b', 'a'] } },
        { id: '2', created_at, text: '引用 https://t.co/example' },
        { id: '1', created_at, text: '本文' },
        { id: '0', created_at: new Date(Date.now() - 7200000).toISOString(), text: '過去' }
      ] });
    }
    if (new URL(url).hostname === 'pbs.twimg.com') return new Response('photo');
    assert.fail(path);
  });
});

/** HonoへJSONを直接渡し、HTTPステータスを確認する。 */
async function post(path, data, status = 200) {
  const result = await app.request(path, { method: 'POST', body: JSON.stringify(data) });
  assert.equal(result.status, status);
}

test('疎通確認とメソッド制限', async () => {
  assert.equal(await (await app.request('/')).text(), 'Hello, World!');
  assert.equal((await app.request('/fav')).status, 405);
  assert.equal((await app.request('/unknown')).status, 404);
});

test('旧形式の項目名とCWを受け付け、空の添付一覧を省く', async () => {
  await post('/postText', { I: 'caller', Text: '本文', Cw: '注意' });
  assert.deepEqual(notes, [{ i: 'caller', text: '本文', cw: '注意', visibility: 'home' }]);
});

test('リノートと既定・指定リアクション', async () => {
  const body = { i: 'bot', noteId: 'abc' };
  await post('/renote', body);
  await post('/fav', body);
  await post('/fav', { ...body, reaction: '🌸' });
  assert.deepEqual(notes, [{ i: 'bot', renoteId: 'abc' }, { ...body, reaction: '❤️' }, { ...body, reaction: '🌸' }]);
});

test('不正な入力、過大な本文、内部向け画像を拒否する', async () => {
  await post('/postText', { text: '本文' }, 400);
  await post('/postText', { i: 'bot', text: 'a'.repeat(1048576) }, 400);
  for (const fields of [{ mediaUrls: [] }, { mediaUrls: Array(11).fill('https://example.org/a') },
    { mediaUrl: 'http://127.0.0.1/a' }, { mediaUrl: 'file:///a' }, { mediaUrl: 'a', mediaUrls: ['b'] }]) {
    await post('/postPict', { i: 'bot', text: '', ...fields }, 400);
  }
  assert.equal(notes.length, 0);
});

test('認証待ち、HTTPSコールバック、転送順、再取得時の重複防止', { timeout: 5000 }, async t => {
  const logger = t.mock.method(console, 'log', () => {});
  const waiting = runOnce();
  while (!logger.mock.callCount()) await sleep(5);
  const auth = new URL(logger.mock.calls[0].arguments[0].split('\n')[1]);
  const headers = { host: 'post.example.org' };
  const callback = '/callback?code=test&state=' + auth.searchParams.get('state');
  await post('/postText', { i: 'bot', text: '認証待ち' });
  assert.equal((await app.request(callback)).status, 400);
  assert.equal((await app.request('/callback?state=bad&code=test', { headers })).status, 400);
  assert.equal((await app.request(callback, { headers })).status, 200);
  assert.equal(await waiting, 0);
  assert.equal((await app.request(callback, { headers })).status, 400);
  assert.equal(await runOnce(), 300000);
  await runOnce();
  assert.equal(notes.length, 4);
  assert.equal(notes[1].text, '本文\nhttps://x.com/i/web/status/1');
  assert.ok(!('fileIds' in notes[1]));
  assert.match(notes[2].text, /引用 https:\/\/t.co\/example/);
  assert.deepEqual(notes[3].fileIds, ['1', '2']);
  assert.equal(notes[3].cw, '注意');
  assert.deepEqual(files.map(form => form.get('file').name), ['b', 'a']);
  assert.equal(JSON.parse(await readFile(join(dir, 'cursor.json'), 'utf8')).since, '3');
});

test('ReDoc本体と全6操作のOpenAPI定義を配信する', async () => {
  const html = await (await app.request('/docs')).text();
  assert.match(html, /spec-url="\/openapi.json"/);
  assert.match(html, /src="\/docs\/redoc.js"/);
  const script = await app.request('/docs/redoc.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);
  assert.ok((await script.arrayBuffer()).byteLength > 0);
  const { paths } = await (await app.request('/openapi.json')).json();
  for (const path of ['/', '/callback']) assert.ok(paths[path].get);
  for (const path of ['/postText', '/postPict', '/renote', '/fav']) {
    assert.ok(paths[path].post.requestBody.required);
  }
  const variants = paths['/postPict'].post.requestBody.content['application/json'].schema.oneOf;
  assert.equal(variants[1].properties.mediaUrls.maxItems, 10);
});
