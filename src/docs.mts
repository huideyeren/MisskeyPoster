import type { Hono } from 'hono';
import { readFile } from 'node:fs/promises';

const token = { type: 'string', minLength: 1, writeOnly: true, description: 'Misskeyのアクセストークン', example: '<TOKEN>' };
const note = {
  text: { type: 'string', description: 'ノート本文', example: '井の頭公園の写真' },
  cw: { type: 'string', nullable: true, description: '注意書き。指定するとホーム公開になります。' }
};
const noteId = { type: 'string', minLength: 1, description: '対象のMisskeyノートID', example: 'abcdef1234' };
const image = { type: 'string', format: 'uri', description: '公開HTTP(S)画像URL。1枚32 MiBまで。', example: 'https://example.org/park.jpg' };
const plain = { 'text/plain': { schema: { type: 'string' } } };

/** Webhook共通の認証項目と空のレスポンスを定義する。 */
function webhook(summary: string, schema: object, imagePost = false) {
  return {
    tags: ['Webhook'], summary,
    requestBody: {
      required: true,
      content: { 'application/json': { schema } }
    },
    responses: {
      200: { description: '操作完了（本文なし）' },
      400: { description: '入力項目が不正、またはJSONが1 MiBを超えています。' },
      ...(imagePost && {
        403: { description: 'アカウント照会でIDを取得できませんでした。' },
        404: { description: '画像取得先が正常に応答しませんでした。' },
        413: { description: '画像が32 MiBを超えています。' }
      }),
      405: { description: 'POSTを使用してください。' },
      500: { description: 'Misskey APIまたは通信のエラー' }
    }
  };
}

/** 操作ごとの必須項目に、呼び出し元のトークンを加える。 */
function body(properties: object, ...required: string[]) {
  return { type: 'object', required: ['i', ...required], properties: { i: token, ...properties } };
}

const spec = {
  openapi: '3.0.3',
  info: { title: 'MisskeyPoster API', version: '1.0.0', description: 'WebhookのJSON本文は1 MiBまでです。各操作に必要な権限を持つトークンを指定してください。' },
  paths: {
    '/postText': { post: webhook('テキストを投稿する', body(note, 'text')) },
    '/postPict': { post: webhook('画像付きノートを投稿する', {
      description: '画像の指定方法はどちらか一方です。キーワードに一致すると設定順で最初の語がCWになります。CW付きはホーム公開で全画像がセンシティブになります。X転送用と異なるトークンにはアカウント情報の読み取り権限も必要です。',
      oneOf: [
        { title: '画像1枚', ...body({ ...note, mediaUrl: image }, 'text', 'mediaUrl') },
        { title: '画像1～10枚（配列順）', ...body({ ...note, mediaUrls: { type: 'array', items: image, minItems: 1, maxItems: 10 } }, 'text', 'mediaUrls') }
      ]
    }, true) },
    '/renote': { post: webhook('リノートする', body({ noteId }, 'noteId')) },
    '/fav': { post: webhook('リアクションを付ける', body({
      noteId, reaction: { type: 'string', nullable: true, minLength: 1, default: '❤️', description: '絵文字。省略時とnullの場合はハートです。' }
    }, 'noteId')) },
    '/': { get: {
      tags: ['稼働確認・認証'], summary: '疎通を確認する',
      responses: { 200: { description: 'Hello, World!', content: plain } }
    } },
    '/callback': { get: {
      tags: ['稼働確認・認証'], summary: 'XのOAuth認証を完了する',
      description: 'クエリなしで認証待ちの有無を確認できます。認証時はXが両方の項目を付けてリダイレクトします。登録したホスト名でアクセスしてください。',
      parameters: [
        { name: 'code', in: 'query', description: '認可コード', schema: { type: 'string' } },
        { name: 'state', in: 'query', description: '認証要求の照合値', schema: { type: 'string' } }
      ],
      responses: {
        200: { description: '認証待ちの状態または保存完了', content: plain },
        400: { description: 'Hostの不一致、無効な認証要求、認証失敗', content: plain }
      }
    } }
  }
};

/** 同じコンテナからReDoc本体と公開用の仕様書を配信する。 */
export function registerDocs(app: Hono) {
  app.get('/openapi.json', c => c.json(spec));
  app.get('/docs/redoc.js', async c => {
    const script = await readFile(new URL('../node_modules/redoc/bundles/redoc.standalone.js', import.meta.url));
    return c.body(script, 200, { 'Content-Type': 'application/javascript' });
  });
  app.get('/docs', c => c.html(`<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MisskeyPoster API</title><style>body{margin:0}</style></head>
<body><redoc spec-url="/openapi.json" disable-google-font></redoc>
<script src="/docs/redoc.js"></script></body></html>`));
}
