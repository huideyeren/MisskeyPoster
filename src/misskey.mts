/** 必須の環境変数が空なら起動時に検出する。 */
function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('Missing ' + name);
  return value;
}
export const host = required('MISSKEY_HOST');
if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host)) throw new Error('Invalid MISSKEY_HOST');
export const miToken = required('MISSKEY_TOKEN');
export const keywords = (process.env.SENSITIVE_KEYWORD ?? 'お清楚ふぉと')
  .split(',').map(word => word.trim()).filter(Boolean);

/** 外部APIのタイムアウトとレート制限の待ち時間を統一する。 */
export async function request(url: string | URL, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(90000) });
  if (!response.ok) {
    const error = Object.assign(new Error(new URL(url).pathname + ' HTTP ' + response.status), { status: response.status });
    const reset = Number(response.headers.get('x-rate-limit-reset')) * 1000;
    const retry = Number(response.headers.get('retry-after')) * 1000;
    if (response.status === 429) throw Object.assign(error, { delay: Math.max(reset - Date.now(), retry) });
    throw error;
  }
  return response;
}

/** 呼び出し元のトークンでMisskeyのJSON APIを実行する。 */
export async function misskey(token: string, path: string, fields: Record<string, unknown> = {}) {
  return request('https://' + host + '/api/' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...fields, i: token })
  });
}

/** 画像と代替テキストをドライブに登録し、添付用IDを返す。 */
export async function upload(token: string, photo: Blob, url: URL, sensitive: boolean, alt?: string) {
  const form = new FormData();
  form.set('i', token);
  form.set('isSensitive', String(sensitive));
  if (alt) form.set('comment', alt);
  form.set('file', photo, url.pathname.split('/').pop() || 'photo');
  const file = await (await request('https://' + host + '/api/drive/files/create', { method: 'POST', body: form })).json();
  if (!file.id) throw new Error('Missing Misskey file ID');
  return file.id as string;
}

/** CWに応じて公開範囲を決め、添付がある場合だけfileIdsを送る。 */
export async function createNote(token: string, text: string, cw: string | null, files: string[] = []) {
  const response = await misskey(token, 'notes/create', {
    text, cw, visibility: cw === null ? 'public' : 'home',
    ...(files.length ? { fileIds: files } : {})
  });
  const note = await response.json();
  if (!note.createdNote?.id) throw new Error('Missing Misskey note ID');
  return note.createdNote.id;
}
