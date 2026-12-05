import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';

const clientId = process.env.X_CLIENT_ID;
if (!clientId) throw new Error('Missing X_CLIENT_ID');
const tokenFile = '/data/x-oauth.json';
const redirectUri = 'http://127.0.0.1:8765/callback';

type Session = { clientId: string, access: string, refresh: string, expires: number };

async function exchange(params: URLSearchParams, previousRefresh?: string): Promise<Session> {
  const headers = new Headers();
  const secret = process.env.X_CLIENT_SECRET;
  if (secret) headers.set('Authorization', 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64'));
  else params.set('client_id', clientId!);
  const response = await fetch('https://api.x.com/2/oauth2/token', {
    method: 'POST', headers, body: params, redirect: 'error', signal: AbortSignal.timeout(30000)
  });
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

export async function accessToken(forceRefresh = false) {
  let session: Session;
  try {
    session = JSON.parse(await readFile(tokenFile, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Run the X authorization command first (see README)');
    throw error;
  }
  if (session.clientId !== clientId || !session.refresh) throw new Error('Run X authorization for this client');
  if (forceRefresh || session.expires <= Date.now() + 60000) {
    session = await exchange(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refresh }), session.refresh);
  }
  return session.access;
}

if (import.meta.main) {
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const url = new URL('https://x.com/i/oauth2/authorize');
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri,
    response_type: 'code', scope: 'tweet.read users.read offline.access', state,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url')
  }).toString();
  console.log('ブラウザで開き、転送元のXアカウントで許可してください。\n' + url);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const input = await prompt.question('移動先のURL全体を貼り付けてください: ');
    if (!URL.canParse(input.trim())) throw new Error('Invalid callback URL');
    const callback = new URL(input.trim());
    const code = callback.searchParams.get('code');
    if (callback.origin + callback.pathname !== redirectUri || callback.searchParams.get('state') !== state || !code)
      throw new Error('Invalid callback URL, state, or authorization code');
    await exchange(new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: redirectUri,
      code_verifier: verifier, code }));
    console.log('Xの認証情報を保存しました。');
  } finally {
    prompt.close();
  }
}
