# MisskeyPoster
A tool for posting on Misskey, including posts with images.

## Xの自分の投稿を5分ごとにMisskeyへ転送する

Docker Compose の `post` 1台で、Xの定期取得、OAuth 2.0コールバック、従来のWebhookを実行します。コンテナ内はHTTPの8080番、ホスト側は `127.0.0.1:18080` です。

1. X Developer Consoleで転送元アカウントが所有するアプリの **User authentication settings** を開き、OAuth 2.0を設定します。コールバックURLには `.env` の `X_REDIRECT_URI` と完全に同じURLを登録してください。既定は `http://127.0.0.1:8080/callback` です。
2. 次のコマンドで設定ファイルを作ります。**Keys and Tokens → OAuth 2.0 Client ID** を `X_CLIENT_ID` に記入します。Web App / Automated App などのconfidential clientは **OAuth 2.0 Client Secret** も `X_CLIENT_SECRET` に記入します。public clientは空欄です。
3. Misskeyのホスト名と、アカウント情報の読み取り・ドライブ書き込み・ノート作成が可能なトークンを設定します。

```sh
(umask 077 && cp -n .env.example .env)
```

リポジトリ直下で起動します。配布イメージを使う場合は、最初のコマンドを `docker compose up -d --pull always --no-build post` に置き換えます。

```sh
docker compose up -d --build post
docker compose logs -f post
```

初回はログに表示されたXの認証URLを開いて許可します。保存後は自動で転送が始まります。Nginx Proxy Managerを使う場合は同じDockerネットワークの `http://post:8080` に転送し、Hostとクエリを保持します。公開URLの例は `https://post.inokashiraskey.jp/callback` です。ローカルでComposeを使う場合はXと環境変数の両方に `http://127.0.0.1:18080/callback` を設定します。

ユーザートークンと更新トークンは名前付きボリューム内の `/data/x-oauth.json` に保存し、有効期限前に自動更新します。既存の転送済みIDは同じボリュームから引き継ぎます。アクセス許可を取り消した場合は再認証してください。[X公式のOAuth 2.0手順](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code)・[Owned Readの適用条件](https://docs.x.com/x-api/getting-started/pricing)

GitHub Actionsは `main` へのpush後に `ghcr.io/huideyeren/misskeyposter` のAMD64・ARM64イメージを配布します。既定タグは `latest` です。特定版を使う場合は、.envに `POLLER_TAG=sha-<コミットの完全なSHA>` を指定します。パッケージが非公開の場合は、取得前に `docker login ghcr.io` で読み取り権限（`read:packages`）のあるclassic PATを使ってログインしてください。

5分ごとに、取得開始時点から過去1時間以内の未転送投稿を古い順に転送します。初回認証より前の投稿は対象外です。返信・リポストは除き、引用投稿は対象に含めます。写真は代替テキスト付きでアップロードし、動画・GIFは元投稿へのリンクで共有します。すべての転送ノートで、本文末尾に改行してXの元投稿URLを付けます。通常は公開投稿です。本文にキーワードが含まれる場合はCW・ホーム公開とし、写真にセンシティブ指定を付けます。X側のセンシティブ指定も写真に反映します。

転送済みIDは名前付きボリュームに保存します。同じボリュームを使って1インスタンスで運用してください。`docker compose down` の後も続きから再開できます。`down -v` は記録を消去します。失敗した投稿は次回再試行します。Misskeyが投稿を受け付けた直後の通信断や異常終了では重複する場合があり、画像アップロード後の失敗ではドライブに画像が残る場合があります。停止やエラーが1時間以上続いた場合も、再開時点で1時間を超えた投稿は転送対象から外れます。

X転送と画像Webhookのキーワードは、環境変数 `SENSITIVE_KEYWORD=お清楚ふぉと,閲覧注意` のように半角カンマで指定します。各語の前後の空白と空の項目は無視します。複数一致した場合は設定順で最初の語をCWに使います。未設定時は「お清楚ふぉと」、空欄ならキーワード判定は無効です。

切り替え時は、IFTTTで同じX投稿をMisskeyにも送る経路があれば、その経路だけ停止してください。

## ディレクトリ構成

- `src/` にNode.jsで直接実行するTypeScriptを配置します。起動処理は `main.mts`、Honoのルーティングは `server.mts`、OpenAPI定義は `docs.mts` です。
- `tests/` にNode.jsとJestのテストを配置します。
- npm、Docker、Composeのコマンドはリポジトリ直下で実行します。

## テスト

Node.js 24で次のコマンドを実行します。`npm test` はNode.js標準の結合テスト（`npm run test:node`）とJestの画像Webhookテスト（`npm run test:jest`）を順に実行します。外部APIはモックで検証します。実アカウントの設定は不要です。

```sh
npm ci
npm test
```

## post のAPIリファレンス

起動後に [ReDoc](http://127.0.0.1:18080/docs) で各操作の入力項目やレスポンスを確認できます。[OpenAPI 3.0.3 定義](http://127.0.0.1:18080/openapi.json) はJSONで取得できます。NPM経由では同じドメインの `/docs`、`/docs/redoc.js`、`/openapi.json` を `post` に転送してください。

公開URLの例は `https://post.inokashiraskey.jp` です。以下のパスを末尾に付けて使用します。

| メソッド | パス | 用途 | 必須項目 | 任意項目 |
| --- | --- | --- | --- | --- |
| GET | `/` | 疎通確認 | なし | なし |
| GET | `/callback` | Xの認証状態の確認・認可コードの受信 | 認可時のみ `code`, `state` | なし |
| POST | `/postText` | テキスト投稿 | `i`, `text` | `cw` |
| POST | `/postPict` | 画像付き投稿 | `i`, `text` と、`mediaUrl` か `mediaUrls` のどちらか一方 | `cw` |
| POST | `/renote` | リノート | `i`, `noteId` | なし |
| POST | `/fav` | リアクション | `i`, `noteId` | `reaction` |

### GET の使い方

- `GET /` は HTTP 200 で `Hello, World!` を返します。
- `GET /callback` をクエリなしで開くと、現在認証を待っているかどうかを日本語で返します。認証を始めるには `docker compose logs post` に表示された最新の認証URLを開きます。
- 許可すると、Xがクエリに `code`（認可コード、文字列）と `state`（認証要求を照合する文字列）を付けてブラウザを戻します。保存に成功すると HTTP 200 と完了メッセージを返します。Host が `X_REDIRECT_URI` と一致しない場合や、要求が無効・使用済みの場合、認証に失敗した場合は HTTP 400 です。

### POST のJSON項目

IFTTTでは Method を `POST`、Content Type を `application/json` に設定し、Body に1 MiB以下のJSONオブジェクトを指定します。項目名は大文字・小文字を区別しません。

| 項目 | 型 | 指定内容 |
| --- | --- | --- |
| `i` | 文字列 | `MISSKEY_HOST` で発行した操作対象アカウントのアクセストークン。毎回必須です。下の例の `<TOKEN>` を実際の値に置き換えます。 |
| `text` | 文字列 | ノート本文。画像付きでも項目は必須です。 |
| `cw` | 文字列または null | 注意書き。指定時はホーム公開、未指定・null は通常公開です。画像投稿では下記のキーワード判定も適用します。 |
| `mediaUrl` | 文字列 | 画像1枚のURL。 |
| `mediaUrls` | 文字列の配列 | 画像1～10枚のURL。配列順に1つのノートに添付します。 |
| `noteId` | 文字列 | 対象のMisskeyノートのID。例として `/notes/abcdef1234` の場合は `abcdef1234` を指定します。 |
| `reaction` | 文字列または null | 付ける絵文字。省略・null の場合は ❤️ です。空文字は指定できません。 |

### POST /postText

```json
{"i":"<TOKEN>","text":"井の頭公園に着きました。"}
```

### POST /postPict

画像1枚の例です。

```json
{"i":"<TOKEN>","text":"公園の桜","mediaUrl":"https://example.org/park.jpg"}
```

複数枚に注意書きを付ける例です。

```json
{
  "i": "<TOKEN>",
  "text": "井の頭公園の写真",
  "cw": "虫の写真があります",
  "mediaUrls": ["https://example.org/park.jpg", "https://example.org/pond.jpg"]
}
```

- 画像は公開HTTP(S) URLから取得し、上限は1枚32 MiBです。取得先とリダイレクト先のローカル・プライベートアドレスへの接続を制限します。
- 本文が `SENSITIVE_KEYWORD` に一致すると、設定順で最初に一致した語を `cw` より優先します。CW付きの投稿はホーム公開になり、全画像にセンシティブ指定が付きます。
- `i` が環境変数 `MISSKEY_TOKEN` と異なる場合、画像取得前に `/api/i` で確認するため、そのトークンにもアカウント情報の読み取り権限が必要です。

### POST /renote

```json
{"i":"<TOKEN>","noteId":"abcdef1234"}
```

### POST /fav

```json
{"i":"<TOKEN>","noteId":"abcdef1234","reaction":"🌸"}
```

### Webhookのレスポンス

POSTのレスポンス本文は空です。HTTPステータスで結果を確認してください。

| HTTP | 意味 |
| --- | --- |
| 200 | 操作が完了しました。 |
| 400 | JSONの不備、本文の容量超過、必須項目の不足、画像URLや枚数の不備などです。 |
| 403 | 画像投稿前のアカウント照会で、成功応答にIDがありませんでした。 |
| 404 | パスが存在しないか、画像取得先がリダイレクト処理後も HTTP 200 を返しませんでした。 |
| 405 | POST専用のパスに別のメソッドでアクセスしました。 |
| 413 | 画像が1枚あたりの容量上限を超えました。 |
| 500 | Misskey APIのエラー（認証・権限エラーを含む）や通信エラーなどで処理に失敗しました。 |
