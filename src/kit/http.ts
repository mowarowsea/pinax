/**
 * よそのサービスに JSON で聞くための下回り。
 *
 * **投げない。** つながらない・時間切れ・HTTP のエラー・JSON でない応答は、全部
 * `{ ok: false, error }` で返す。error は「どのサービスに・何が起きたか」が分かる日本語で、
 * 画面やログにそのまま出せる。止めるか、手入力に倒すか、黙って飛ばすかは呼ぶ側が決める。
 *
 * platform-kit (自作サービスの共通部品) の 1 ファイル。各システムには写しで置いてある。
 * 直す時は、同じフォルダの CLAUDE.md の手順で全システムへ届けること。
 */

/** よそのサービスへのつなぎ方。各システムが自分の設定から組み立てて渡す */
export interface ServiceOptions {
  /** つなぐ先 (`http://127.0.0.1:3838` など)。空なら聞きに行かない */
  baseUrl: string;
  /** 付けると `Authorization: Bearer <token>` を送る。空なら送らない */
  token?: string;
  /** 応答を待つ上限 (ミリ秒)。省けば DEFAULT_TIMEOUT_MS */
  timeoutMs?: number;
  /** テストで差し替える口 */
  fetch?: typeof fetch;
}

/** 聞いた結果。失敗も値で返す */
export type ServiceResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      /** HTTP の状態コード。つながらなかった・時間切れ・未設定の時は null */
      status: number | null;
      /** 何が起きたか。「蔵書 (pinax) に接続できません (http://…): …」のように相手の名前から書く */
      error: string;
    };

export interface JsonRequest {
  /** 省けば、body があれば POST、無ければ GET */
  method?: 'GET' | 'POST';
  /** URL に付ける検索条件 */
  query?: Record<string, string>;
  /** JSON にして送る中身 */
  body?: unknown;
}

export const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * JSON を返す口を叩く。
 *
 * @param label 相手の呼び名。エラーの文頭に使う (`蔵書 (pinax)` など)
 * @param path `/api/...`。baseUrl の後ろにそのまま付ける
 */
export async function requestJson<T>(
  label: string,
  opts: ServiceOptions,
  path: string,
  req: JsonRequest = {},
): Promise<ServiceResult<T>> {
  if (!opts.baseUrl) return { ok: false, status: null, error: `${label} の問い合わせ先が未設定です` };

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const base = opts.baseUrl.replace(/\/+$/, '');
  const search = req.query ? `?${new URLSearchParams(req.query).toString()}` : '';
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (req.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(req.body);
  }

  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(`${base}${path}${search}`, {
      method: req.method ?? (body === undefined ? 'GET' : 'POST'),
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { ok: false, status: null, error: unreachable(label, base, timeoutMs, e) };
  }

  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    const why = isTimeout(e) ? `${timeoutMs}ms を過ぎました` : reasonOf(e);
    return { ok: false, status: res.status, error: `${label} の応答を読み切れませんでした (${why})` };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, error: refused(label, res.status, text, { base, path, withToken: !!opts.token }) };
  }

  try {
    return { ok: true, data: JSON.parse(text) as T };
  } catch {
    return { ok: false, status: res.status, error: `${label} の応答が JSON ではありません (${base}${path})` };
  }
}

function unreachable(label: string, base: string, timeoutMs: number, e: unknown): string {
  if (isTimeout(e)) return `${label} が ${timeoutMs}ms 以内に答えませんでした (${base})`;
  return `${label} に接続できません (${base}): ${reasonOf(e)}`;
}

function isTimeout(e: unknown): boolean {
  return e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
}

/**
 * fetch の失敗は「fetch failed」としか言わないので、下の原因を添える。
 * コード (ECONNREFUSED など) があればそれ、無ければ原因の文言 (使えないポートの「bad port」など)
 */
function reasonOf(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const cause: unknown = (e as Error & { cause?: unknown }).cause;
  let extra = '';
  if (cause && typeof cause === 'object') {
    if ('code' in cause && cause.code) extra = String(cause.code);
    else if (cause instanceof Error) extra = cause.message;
  }
  return extra && !e.message.includes(extra) ? `${e.message} (${extra})` : e.message;
}

function refused(
  label: string,
  status: number,
  text: string,
  at: { base: string; path: string; withToken: boolean },
): string {
  const detail = detailOf(text);
  const tail = detail ? `: ${detail}` : '';
  if (status === 401 || status === 403) {
    const hint = at.withToken
      ? 'トークンが向こうの設定と同じか確かめてください'
      : 'トークンを付けずに聞いています。こちらの設定にトークンを入れてください';
    return `${label} に断られました (HTTP ${status})。${hint}${tail}`;
  }
  // 決まった口 (/api/…) が 404 なら、答えているのが別のサーバーか、相手が古くてその口が無い。
  // 同じポートを別のサーバーが先に握っていると起きる (127.0.0.1 への束縛は 0.0.0.0 より優先される)。
  // 「その物が無い」の意味で 404 を返す口を叩く時は、呼ぶ側で status を見て言い換えること
  if (status === 404) {
    return `${label} に ${at.path} がありません (HTTP 404)。${at.base} で別のサーバーが答えているか、${label} が古い版です${tail}`;
  }
  return `${label} が HTTP ${status} を返しました${tail}`;
}

/** エラー応答の中身。自作サービスは `{ "error": "…" }` で返すので、まずそれを拾う */
function detailOf(text: string): string {
  try {
    const json = JSON.parse(text) as { error?: unknown; message?: unknown };
    const parts = [json.error, json.message].filter((v): v is string => typeof v === 'string' && v !== '');
    if (parts.length > 0) return [...new Set(parts)].join(': ');
  } catch {
    // JSON でなければ、本文の頭をそのまま見せる
  }
  return text.trim().slice(0, 200);
}
