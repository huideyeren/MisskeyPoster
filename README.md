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

初回認証または再認証は運用先のComposeディレクトリで行います。既存のワーカーは先に停止します。

```sh
docker compose stop post
docker compose pull post
docker compose run --rm --no-deps -p 127.0.0.1:18080:8080 post node oauth.mts --listen
```

認証コマンドの実行中に登録したコールバックURLを直接開くと受信準備を確認できます。端末に表示されたXの認証URLをブラウザで開いて許可すると、自動でコールバックに戻ります。「Xの認証情報を保存しました」と表示されたら転送ワーカーを起動してください。

公開ドメインで受信する例は `X_REDIRECT_URI=https://post.inokashiraskey.jp/callback` です。ホスト上のHTTPSプロキシから `http://127.0.0.1:18080/callback` に元のHostとクエリを保持して転送します。ローカルのブラウザからプロキシなしで直接受ける場合は、Xと `X_REDIRECT_URI` のループバックURLを既定の8080番にそろえ、上のポート指定を `127.0.0.1:8080:8080` にします。

公開IPで受信する場合は、例えば `X_REDIRECT_URI=https://203.0.113.10:8080/callback` とし、例のIPを実際の公開IPに置き換えます。そのIPに有効なTLS証明書を持つリバースプロキシで公開IPの8080番を待ち受け、同じホストの `http://127.0.0.1:18080` に転送します。プロキシは公開IPだけにバインドし、元のHost（ポートを含む）とパス・クエリを保持してください。コールバックには認可コードが含まれるので、そのパスのアクセスログは無効にしてください。

ループバックURLを使い、Dockerが別のサーバーで動く場合は、ブラウザを使うPCから `ssh -L 8080:127.0.0.1:18080 user@server` で接続し、そのSSHセッション内で上のコマンドを実行します。手動でURLを貼り付ける従来の方式も `docker compose run --rm --no-deps post node oauth.mts` で利用できます。

```sh
docker compose up -d --no-build post
docker compose logs -f post
```

ユーザートークンと更新トークンは名前付きボリューム内の `/data/x-oauth.json` に保存し、有効期限前に自動更新します。既存の転送済みIDは同じボリュームから引き継ぎます。アクセス許可を取り消した場合は再認証してください。[X公式のOAuth 2.0手順](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code)・[Owned Readの適用条件](https://docs.x.com/x-api/getting-started/pricing)

GitHub Actionsは `main` へのpush後に `ghcr.io/huideyeren/misskeyposter` のAMD64・ARM64イメージを配布します。既定タグは `latest` です。特定版を使う場合は、.envに `POLLER_TAG=sha-<コミットの完全なSHA>` を指定します。パッケージが非公開の場合は、取得前に `docker login ghcr.io` で読み取り権限（`read:packages`）のあるclassic PATを使ってログインしてください。

5分ごとに、取得開始時点から過去1時間以内の未転送投稿を古い順に転送します。初回認証より前の投稿は対象外です。返信・リポストは除き、引用投稿は対象に含めます。写真は代替テキスト付きでアップロードし、動画・GIFは元投稿へのリンクで共有します。すべての転送ノートで、本文末尾に改行してXの元投稿URLを付けます。通常は公開投稿です。本文にキーワードが含まれる場合はCW・ホーム公開とし、写真にセンシティブ指定を付けます。X側のセンシティブ指定も写真に反映します。

転送済みIDは名前付きボリュームに保存します。同じボリュームを使って1インスタンスで運用してください。`docker compose down` の後も続きから再開できます。`down -v` は記録を消去します。失敗した投稿は次回再試行します。Misskeyが投稿を受け付けた直後の通信断や異常終了では重複する場合があり、画像アップロード後の失敗ではドライブに画像が残る場合があります。停止やエラーが1時間以上続いた場合も、再開時点で1時間を超えた投稿は転送対象から外れます。

X転送と画像Webhookのキーワードは、環境変数 `SENSITIVE_KEYWORD=お清楚ふぉと,閲覧注意` のように半角カンマで指定します。各語の前後の空白と空の項目は無視します。複数一致した場合は設定順で最初の語をCWに使います。未設定時は「お清楚ふぉと」、空欄ならキーワード判定は無効です。

切り替え時は、IFTTTで同じX投稿をMisskeyにも送る経路があれば、その経路だけ停止してください。

## post のAPIリファレンス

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

## 旧C#版を単独でビルド・実行する場合

Requires a stable .NET 10 SDK, or Docker. SDK selection permits newer .NET 10
feature bands and security patches while staying on .NET 10.

```sh
dotnet build MisskeyPoster.sln -c Release
docker build --pull -t misskeyposter:local .
docker run --rm -p 127.0.0.1:8080:8080 \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m,mode=1777 \
  --tmpfs /media:rw,noexec,nosuid,size=128m,uid=1654,gid=1654,mode=0700 \
  --cap-drop=ALL --security-opt=no-new-privileges \
  -e MISSKEY_HOST=misskey.io \
  misskeyposter:local
```

`GET /` returns `Hello, World!`. Swagger is available at `/swagger` only when
`ASPNETCORE_ENVIRONMENT=Development`.

## Container security and updates

- The build uses the official .NET 10 Ubuntu 24.04 SDK image. The runtime uses
  `10.0-noble-chiseled`, which omits the shell and package manager.
- The app runs as the unprivileged `app` user (UID/GID 1654). Application binaries
  and configuration in `/app` remain root-owned. `/media` is the working directory
  for temporary image downloads; the content root remains `/app`.
- The example uses a read-only root filesystem, drops Linux capabilities, and
  limits temporary storage. Concurrent image requests share the `/media` limit;
  adjust it to expected image sizes and concurrency. Temporary files disappear
  when the container stops.
- Image tags track servicing updates. Rebuild regularly with `docker build --pull`
  and recreate running containers to apply .NET and OS security patches. Existing
  containers do not update automatically.
- Check direct and transitive dependencies with
  `dotnet list MisskeyPoster.sln package --vulnerable --include-transitive` and scan
  the built image with your deployment's container vulnerability scanner.

The service accepts Misskey tokens and downloads caller-supplied image URLs.
Keep access restricted to trusted callers, terminate HTTPS at a reverse proxy,
and restrict outbound network access if exposing it beyond a trusted network.
Container hardening does not add API authentication or protection against SSRF.

### Verification on 2026-10-24

The image `misskeyposter:net10-local` was built and tested on Linux ARM64 with
.NET/ASP.NET Core 10.0.13. Checks passed for Production startup, Swagger exclusion
in Production, Development OpenAPI generation for all five routes, non-root
execution, read-only `/app`, writable temporary storage, and image cleanup after
an upstream connection failure. No real Misskey post was sent; successful posting
to a live server and other CPU architectures were not tested.

NuGet reported no known vulnerabilities in direct or transitive dependencies.
Docker Scout 0.20.0 reported zero Critical/High findings and two Medium findings
in the base image's `glibc` package (`2.39-0ubuntu8.9`):

- [CVE-2026-89092](https://ubuntu.com/security/CVE-2026-89092)
- [CVE-2026-18374](https://ubuntu.com/security/CVE-2026-18374)

At verification time, Scout reported no fixed package version and Ubuntu listed
24.04 as vulnerable. These findings remain unresolved; rebuild and rescan when
the base image receives fixes. A clean dependency audit is not a guarantee that
the container or application has no vulnerabilities.

Exposure assessment: the inspected image contains no `nscd`, which is required
for CVE-2026-89092. No direct native interop or attacker-controlled `fopen` mode
was found in the application source for CVE-2026-18374. Dependency internals were
not exhaustively reviewed, so this is a limited assessment rather than proof
that the second finding is unreachable.
