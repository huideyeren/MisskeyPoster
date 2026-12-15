import { jest, test, expect, beforeEach } from '@jest/globals';

Object.assign(process.env, {
  X_CLIENT_ID: 'test', MISSKEY_HOST: 'example.org', MISSKEY_TOKEN: 'bot',
  X_REDIRECT_URI: 'https://post.example.org/callback', SENSITIVE_KEYWORD: '注意,写真'
});
const download = jest.fn(async url => new Blob([url.pathname]));
jest.unstable_mockModule('node:https', () => ({ get: jest.fn() }));
const images = await import('../src/images.mts');
jest.unstable_mockModule('../src/images.mts', () => ({ ...images, download }));
const { createApp } = await import('../src/server.mts');
const app = createApp(() => undefined);
const uploads = [];
const notes = [];

beforeEach(() => {
  download.mockClear();
  uploads.length = notes.length = 0;
  globalThis.fetch = jest.fn(async (url, { body }) => {
    if (url.endsWith('/drive/files/create')) {
      uploads.push(body);
      return Response.json({ id: body.get('file').name });
    }
    if (url.endsWith('/notes/create')) {
      notes.push(JSON.parse(body));
      return Response.json({ createdNote: { id: 'note' } });
    }
    throw new Error('Unexpected API request');
  });
});

/** 外部通信をモックした画像投稿リクエストを送る。 */
async function picture(fields) {
  return app.request('/postPict', {
    method: 'POST', body: JSON.stringify({ i: 'bot', text: '公園', ...fields })
  });
}

test('従来のmediaUrlで1枚を公開投稿する', async () => {
  const result = await picture({ mediaUrl: 'https://example.org/a.jpg' });
  expect(result.status).toBe(200);
  expect(notes[0]).toMatchObject({ visibility: 'public', cw: null, fileIds: ['a.jpg'] });
  expect(uploads[0].get('isSensitive')).toBe('false');
});

test('10枚の順番を維持し、設定順で最初のキーワードを全画像に適用する', async () => {
  const names = Array.from({ length: 10 }, (_, index) => index + '.jpg');
  const result = await picture({
    text: '写真 注意', cw: '手動', mediaUrls: names.map(name => 'https://example.org/' + name)
  });
  expect(result.status).toBe(200);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({ visibility: 'home', cw: '注意', fileIds: names });
  expect(uploads).toHaveLength(10);
  expect(uploads.every(form => form.get('isSensitive') === 'true')).toBe(true);
});

test('画像取得が途中で失敗した場合に不完全なノートを作らない', async () => {
  download.mockResolvedValueOnce(new Blob(['first'])).mockRejectedValueOnce(new images.ImageError(404));
  const result = await picture({ mediaUrls: ['https://example.org/a', 'https://example.org/b'] });
  expect(result.status).toBe(404);
  expect(notes).toHaveLength(0);
});
