import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline/promises';

const clientId = process.env.X_CLIENT_ID;
if (!clientId) throw new Error('Missing X_CLIENT_ID');
const tokenFile = (process.env.DATA_DIR || '/data') + '/x-oauth.json';
const localCallback = 'http://127.0.0.1:8080/callback';
const redirectUri = process.env.X_REDIRECT_URI || localCallback;
export const redirect = URL.parse(redirectUri);
if (!redirect || redirect.origin + '/callback' !== redirectUri ||
    (redirect.protocol !== 'https:' && redirectUri !== localCallback && redirectUri !== 'http://127.0.0.1:18080/callback'))
  throw new Error('X_REDIRECT_URI must be an HTTPS URL ending in /callback or the default loopback URL');

export class AuthorizationRequired extends Error {}

type Session = { clientId: string, access: string, refresh: string, expires: number };

/** 認可コードまたは更新トークンを交換し、認証情報を安全に置換する。 */
async function exchange(params: URLSearchParams, previousRefresh?: string): Promise<Session> {
  const headers = new Headers();
  const secret = process.env.X_CLIENT_SECRET;
  if (secret) headers.set('Authorization', 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64'));
  else params.set('client_id', clientId!);
  const response = await fetch('https://api.x.com/2/oauth2/token', {
    method: 'POST', headers, body: params, redirect: 'error', signal: AbortSignal.timeout(30000)
  });
  if (previousRefresh && response.status === 400 && (await response.json().catch(() => null))?.error === 'invalid_grant')
    throw new AuthorizationRequired();
  if (!response.ok) throw new Error('X token exchange HTTP ' + response.status +
    (response.status === 400 ? ' — run the authorization command again if consent has expired' : ''));
  const result = await response.json();
  const refresh = result.refresh_token ?? previousRefresh;
  if (!result.access_token || !refresh || !(Number(result.expires_in) > 0))
    throw new Error('Incomplete X token response');
  const session = { clientId: clientId!, access: result.access_token, refresh,
    expires: Date.now() + Number(result.expires_in) * 1000 };
  const temp = tokenFile + '.' + randomBytes(12).toString('hex');
  await writeFile(temp, JSON.stringify(session), { flag: 'wx', mode: 0o600, flush: true });
  await rename(temp, tokenFile);
  return session;
}

/** 保存済みの認証を読み、失効の1分前から更新する。 */
export async function accessToken(forceRefresh = false) {
  let session: Session;
  try {
    session = JSON.parse(await readFile(tokenFile, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new AuthorizationRequired();
    throw error;
  }
  if (session.clientId !== clientId || !session.refresh) throw new AuthorizationRequired();
  if (forceRefresh || session.expires <= Date.now() + 60000) {
    session = await exchange(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refresh }), session.refresh);
  }
  return session.access;
}

/** 認証要求ごとにPKCEとstateを発行し、保存完了をワーカーに通知する。 */
export function beginAuthorization() {
  const { promise: completed, resolve } = Promise.withResolvers<void>();
  let busy = false;
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const url = new URL('https://x.com/i/oauth2/authorize');
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri,
    response_type: 'code', scope: 'tweet.read users.read offline.access', state,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url')
  }).toString();
  const instructions = 'ブラウザで開き、転送元のXアカウントで許可してください。\n' + url;
  /** 戻り先とstateを照合し、同じ認証要求の並行処理と再利用を防ぐ。 */
  async function authorize(callback: URL) {
    const code = callback.searchParams.get('code');
    if (callback.origin + callback.pathname !== redirectUri || callback.searchParams.get('state') !== state || !code)
      throw new Error('Invalid callback URL, state, or authorization code');
    if (busy) throw new Error('Authorization already used');
    busy = true;
    try {
      await exchange(new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: redirectUri,
        code_verifier: verifier, code }));
    } catch (error) {
      busy = false;
      throw error;
    }
    console.log('Xの認証情報を保存しました。');
    resolve();
  }
  return { instructions, authorize, state, completed };
}

if (import.meta.main) {
  const { instructions, authorize, state } = beginAuthorization();
  if (process.argv.includes('--listen')) {
    let processing = false;
    const server = createServer(async (req, res) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      const callback = URL.parse(req.url ?? '', redirectUri);
      if (req.method !== 'GET' || req.headers.host !== redirect.host ||
          !callback || callback.origin + callback.pathname !== redirectUri) {
        res.writeHead(404).end('対象外のリクエストです。');
        return;
      }
      if (!callback.search) {
        res.end('コールバックの受信準備ができています。端末に表示されたXの認証URLを開いてください。');
        return;
      }
      if (callback.searchParams.get('state') !== state || processing) {
        res.writeHead(400).end('この認証要求は受け付けられません。');
        return;
      }
      processing = true;
      try {
        await authorize(callback);
        res.end('Xの認証情報を保存しました。このタブを閉じてください。');
      } catch {
        res.writeHead(400).end('認証できませんでした。端末で認証コマンドを再実行してください。');
        console.error('Xの認証に失敗しました。');
        process.exitCode = 1;
      } finally {
        server.close();
      }
    });
    server.listen(8080, '0.0.0.0', () => console.log(instructions));
  } else {
    console.log(instructions);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const input = await prompt.question('移動先のURL全体を貼り付けてください: ');
      if (!URL.canParse(input.trim())) throw new Error('Invalid callback URL');
      await authorize(new URL(input.trim()));
    } finally {
      prompt.close();
    }
  }
}
