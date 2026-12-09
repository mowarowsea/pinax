/**
 * LocalLauncher のハブへの窓口 (名簿と通知の中継)。
 *
 * **通知はハブに渡したら終わり。** ntfy に届けるのも、届かなかった時に送り直すのも、
 * 誰のスマホに出すのか (プロフィール) を決めるのもハブの仕事。こちらは「ハブが受け取ったか」
 * だけを見ればよい。
 *
 * ハブは同じ PC の LocalLauncher (`http://127.0.0.1:8765`)。どこにあるかは呼ぶ側が渡す
 * (各システムは環境変数 `LOCALLAUNCHER_URL` か config で差し替えられるようにしている)。
 * URL が空なら何もしない。
 *
 * platform-kit (自作サービスの共通部品) の 1 ファイル。各システムには写しで置いてある。
 * 直す時は、同じフォルダの CLAUDE.md の手順で全システムへ届けること。
 */

export const DEFAULT_HUB_URL = 'http://127.0.0.1:8765';

export interface HubNotification {
  /** 送り手のサービス ID (LocalLauncher の config.yaml の id) */
  source: string;
  title: string;
  body?: string;
  /**
   * 頭に付ける絵文字 1 つ (種類の印)。**サービス名とアイコンはハブが付ける** ので、
   * title に自分の名前は書かない
   */
  emoji?: string;
  /** 押した時に開く URL。自分の公開 URL からの相対でよい (`#/series/3` など)。省けば自分の画面 */
  click?: string;
  /** 通知に載せる画像 (表紙・スクショ)。相対でよい。スマホが自分で取りに来る */
  attach?: string;
  /** 画像の保存名 (`cover.jpg` など)。省けば URL から */
  attach_name?: string;
  /** ntfy のタグ。絵文字は emoji で渡す */
  tags?: string[];
  /** 1〜5。既定 3 */
  priority?: number;
  /** 宛先プロフィール。省けば送り手のサービスの profiles */
  profiles?: string[];
  /** 'ntfy' / 'toast' に絞る。省けば宛先の設定どおり全部 */
  channels?: ('ntfy' | 'toast')[];
  /**
   * 同じ通知を 2 回出さないための鍵。応答を取りこぼして送り直しても、ハブは同じ鍵を
   * 2 度は受けない。**取りこぼしたら同じ鍵で送り直す**こと
   */
  dedupe_key?: string;
  /** これを過ぎても届かなければ捨てる (秒)。既定 24 時間 */
  ttl_sec?: number;
}

export interface HubOptions {
  url: string;
  /** テストで差し替える口 */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * ハブに通知を渡す。受け取ってもらえたら true。
 *
 * **投げない。** ハブが落ちていても呼び出し元の本流は止めない — false を見て
 * 後で送り直すかどうかは呼び出し元が決める。
 */
export async function hubNotify(n: HubNotification, opts: HubOptions): Promise<boolean> {
  if (!opts.url) return false;
  const f = opts.fetch ?? fetch;
  try {
    const res = await f(`${opts.url.replace(/\/+$/, '')}/api/hub/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(n),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
    });
    // 202 = 受け付けた、200 = 同じ dedupe_key で受け付け済み。どちらも「渡せた」
    return res.ok;
  } catch {
    return false;
  }
}

/** 名簿の 1 件 (GET /api/hub/registry/:id) */
export interface HubService {
  id: string;
  name: string;
  /** 通知の頭に付く短い名前 (config.yaml の short_name。無ければ name) */
  short_name: string;
  description: string;
  /** 同じ PC から他サービスがつなぐ先 (`http://127.0.0.1:3838` など) */
  base_url: string | null;
  health_url: string | null;
  /** 人が開く URL (スマホから届くもの) */
  public_urls: { label: string; url: string }[];
  profiles: string[];
}

/** 名簿からサービスを 1 件引く。ハブが落ちている・載っていない時は null */
export async function hubLookup(id: string, opts: HubOptions): Promise<HubService | null> {
  if (!opts.url) return null;
  const f = opts.fetch ?? fetch;
  try {
    const res = await f(`${opts.url.replace(/\/+$/, '')}/api/hub/registry/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as HubService;
  } catch {
    return null;
  }
}
