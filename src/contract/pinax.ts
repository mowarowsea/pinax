import { requestJson, type ServiceOptions, type ServiceResult } from '../kit/http.js';

/**
 * pinax の API の約束 (型) と、よそから pinax に聞く窓口 (呼び出し)。
 *
 * **本物は pinax の `src/contract/pinax.ts`** (C:\Users\seamo\pinax\src\contract\pinax.ts)。
 * 次の場所にあるのは写しで、そちらでは直さない (それぞれのテストがずれを見張る):
 * - PowerDowner `src/peers/pinax.ts` … 「この巻もう持ってる?」をまとめて聞く (askOwned)、作品名の候補 (searchSeries)
 * - DryEyes `backend/src/peers/pinax.ts` … 投入設定の作者・作品名を、棚の綴りから選ばせる (searchSeries)
 *
 * pinax 自身は、応答 (server.ts) をここの型に `satisfies` で合わせて検査している。
 * **変える時は** 本物を直し、pinax で型検査とテスト → 上の写しを全部、本物の中身で上書き →
 * 写しを持つシステムで型検査とテスト。import してよいのは共通部品の `../kit/http.js` だけ
 * (本物も写しも src の 1 つ下に置くので、どちらでも同じ場所で解決する)。
 */

const LABEL = '蔵書 (pinax)';

// ---- pinax の API の約束 ------------------------------------------------------

/** POST /api/own で聞く 1 件。DryEyes から届いた生テキストをそのまま渡してもよい */
export interface OwnQuery {
  title?: string | null;
  author?: string | null;
  volume?: string | number | null;
  rawText?: string | null;
}

/** 巻の数え方 */
export type VolumeUnit = '巻' | '話';

/** POST /api/own の答え 1 件 */
export interface OwnAnswer {
  /** 問い合わせをどう読んだか。読み方が食い違った時に追えるように返す */
  parsed: { seriesKey: string; volumeFrom: number | null; volumeTo: number | null; unit: VolumeUnit };
  owned: boolean;
  /** 所持のうち、問い合わせ範囲で埋まっていない巻。作品が無い・巻数を読めない時は null */
  missing: number[] | null;
  /** 当たった作品 */
  series: { id: number; label: string; folder: string; completed: boolean }[];
  reason: string;
}

/** POST /api/own の応答。answers は聞いた順に並ぶ */
export interface OwnResponse {
  answers: OwnAnswer[];
}

/** 一度に聞ける件数の上限。pinax はこれを超えると 400 を返す */
export const OWN_MAX_PER_REQUEST = 200;

/** GET /api/series の 1 件のうち、他のサービスが読んでいる分 (pinax はもっと多く返す) */
export interface SeriesRow {
  id: number;
  /** 棚の綴りそのまま (正規化は pinax の突き合わせにだけ使う) */
  title: string;
  author: string | null;
  /** 手元にあるファイルの数 */
  fileCount: number;
  /** 外の書誌と突き合わせた棚の状態。label は「続きが出ている — 8〜15巻が未所持」など */
  shelf: { label: string };
}

/** GET /api/series の応答 */
export interface SeriesPage {
  items: SeriesRow[];
}

// ---- 呼び出し ----------------------------------------------------------------

/** 作者名・作品名の候補として見せる、棚にある作品 1 件 */
export interface ShelfSeries {
  id: number;
  title: string;
  author: string | null;
  /** 手元にある冊数。同名の別作品や、名前だけ似た別シリーズを見分ける手がかり */
  files: number;
  /** 「続きが出ている — 8〜15巻が未所持」など。落とす価値があるかがここで分かる */
  shelf: string | null;
}

/** pinax へのつなぎ方。聞けなかった理由を残したい時は log を渡す */
export interface PinaxOptions extends ServiceOptions {
  log?: (message: string) => void;
}

/**
 * 作者名・作品名の部分一致で棚を引く。空の検索語では聞きに行かない。
 *
 * 件数を絞るのは、これが「選ばせる」ための一覧だから。数十件並べると結局読めない。
 */
export async function searchSeries(
  opts: ServiceOptions,
  q: string,
  limit = 8,
): Promise<ServiceResult<ShelfSeries[]>> {
  const query = q.trim();
  if (!query) return { ok: true, data: [] };
  const r = await requestJson<SeriesPage>(LABEL, opts, '/api/series', {
    query: { q: query, limit: String(limit), sort: 'title' },
  });
  if (!r.ok) return r;
  return { ok: true, data: (r.data.items ?? []).map(toShelfSeries) };
}

function toShelfSeries(row: SeriesRow): ShelfSeries {
  return {
    id: row.id,
    title: row.title,
    author: row.author ?? null,
    // 応答は外から来るものなので、欠けていても候補は出せるよう既定に倒す
    files: row.fileCount ?? 0,
    shelf: row.shelf?.label ?? null,
  };
}

/**
 * 「この巻もう持ってる?」をまとめて聞く。上限ごとに分けて聞く。
 *
 * **必ず queries と同じ長さ・同じ並びで返す。** 聞けなかった件は null。null をどう扱うか
 * (PowerDowner は「持っていない」に倒して落とす) は呼ぶ側が決める。投げない。
 * 聞けなかった理由は opts.log に渡す。
 */
export async function askOwned(opts: PinaxOptions, queries: OwnQuery[]): Promise<(OwnAnswer | null)[]> {
  const answers = new Array<OwnAnswer | null>(queries.length).fill(null);
  if (queries.length === 0) return answers;
  if (!opts.baseUrl) {
    opts.log?.(`問い合わせ先が未設定なので、所持を聞いていません (${queries.length} 件は答え無し)`);
    return answers;
  }

  for (let offset = 0; offset < queries.length; offset += OWN_MAX_PER_REQUEST) {
    const chunk = queries.slice(offset, offset + OWN_MAX_PER_REQUEST);
    const r = await requestJson<OwnResponse>(LABEL, opts, '/api/own', { method: 'POST', body: { items: chunk } });
    if (!r.ok) {
      opts.log?.(`所持を聞けませんでした (${r.error})。${chunk.length} 件は答え無し`);
      continue;
    }
    const got = Array.isArray(r.data.answers) ? r.data.answers : [];
    // 数が合わない答えは並びを信用できないので丸ごと捨てる。
    // ずれたまま使うと、別の作品の答えで判断してしまう
    if (got.length !== chunk.length) {
      opts.log?.(`答えの数が合いません (${chunk.length} 件聞いて ${got.length} 件)。${chunk.length} 件は答え無し`);
      continue;
    }
    got.forEach((answer, i) => {
      answers[offset + i] = answer;
    });
  }
  return answers;
}
