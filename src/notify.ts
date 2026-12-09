import { coverUrlOf } from './catalog.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { hubNotify, type HubOptions } from './kit/hub.js';

/**
 * 新着の通知。
 *
 * **画面のお知らせと通知は別物。** お知らせ (events 表) には必ず残し、通知は
 * 「出せたら出す」。ハブ (LocalLauncher) が落ちていても新着が消えないようにするため。
 *
 * 配達 (ntfy・誰のスマホに出すか・届かなかった時の送り直し) はハブの仕事。
 * pinax はハブが受け取るまで events の「未通知」の印を外さないだけ。
 *
 * PowerDowner とは担当が違う: 「ダウンロードが終わった」は向こうが出す。
 * pinax が出すのは「棚に増えた」だけ。二重に鳴らさない。
 *
 * **見た目の分担。** 「pinax」の名前とファビコンはハブが付ける (自分では名乗らない)。
 * こちらが付けるのは中身だけ — 種類の絵文字と、作品の表紙。飛び先も表紙も
 * 相対 URL で渡せば、ハブが名簿の公開 URL (スマホから届く方) で解決する。
 */

const KIND_LABEL: Record<string, string> = {
  series_added: '新しい作品',
  volume_added: '新刊',
  series_completed: '完結',
  volume_gone: '見当たらない',
};

const KIND_EMOJI: Record<string, string> = {
  series_added: '📚',
  volume_added: '📖',
  series_completed: '🏁',
  volume_gone: '⚠️',
};

/** 作品の代表表紙 (棚の一覧に並ぶ 1 枚)。まだ無ければ null — 表紙は 5 分ごとに少しずつ埋まる */
function coverOf(db: Db, seriesId: number): { url: string; name: string } | null {
  const row = db.raw
    .prepare("SELECT id, file, content_type FROM covers WHERE series_id = ? AND slot = ''")
    .get(seriesId) as { id: number; file: string; content_type: string | null } | undefined;
  if (!row) return null;
  const ext = /png/.test(row.content_type ?? '') ? 'png' : /webp/.test(row.content_type ?? '') ? 'webp' : 'jpg';
  return { url: coverUrlOf(row.id, row.file), name: `cover.${ext}` };
}

export async function pushPending(
  db: Db,
  cfg: Config,
  opts: Pick<HubOptions, 'fetch'> = {}
): Promise<number> {
  const pending = db.takeUnnotified(20);
  if (!pending.length) return 0;

  // ハブを使わない設定なら、通知済みの印だけ付けて終わり。
  // 印を付けないと溜まり続け、後から設定した時に全部まとめて鳴る
  if (!cfg.notify.hubUrl) {
    db.markNotified(pending.map((e) => Number(e.id)));
    return 0;
  }

  const sent: number[] = [];
  for (const e of pending) {
    const kind = String(e.kind);
    const seriesId = e.series_id ? Number(e.series_id) : null;
    const cover = seriesId ? coverOf(db, seriesId) : null;
    const ok = await hubNotify(
      {
        source: 'pinax',
        title: `${KIND_LABEL[kind] ?? kind}: ${String(e.title)}`,
        body: String(e.detail ?? ''),
        emoji: KIND_EMOJI[kind] ?? '📚',
        // 作品が分かれば作品の画面、分からなければ pinax の頭 (ハブの既定)
        click: seriesId ? `#/series/${seriesId}` : undefined,
        attach: cover?.url,
        attach_name: cover?.name,
        // 応答を取りこぼして送り直しても、ハブ側で 1 件にまとまる
        dedupe_key: `pinax:event:${Number(e.id)}`,
      },
      { url: cfg.notify.hubUrl, fetch: opts.fetch }
    );
    // 届かなければハブは落ちている。残りを 1 件ずつタイムアウトまで待たず、次の機会に回す
    if (!ok) break;
    sent.push(Number(e.id));
  }
  db.markNotified(sent);
  return sent.length;
}
