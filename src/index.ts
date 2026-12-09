import os from 'node:os';
import { loadConfig } from './config.js';
import { Db } from './db.js';
import { buildServer } from './server.js';
import { scanAll } from './scan/scanner.js';
import { pushPending } from './notify.js';
import { fillMissingCovers, fillVolumeCovers } from './bib/enrich.js';

/**
 * 起動。
 *
 * LocalLauncher から起動される前提なので:
 *  - **フォアグラウンドで走り続ける** (デーモン化しない。生死を見失わせない)
 *  - **対話的な入力を一切求めない** (設定は config.json だけで完結する)
 *  - `GET /api/health` が生きていれば 200 を返す
 */

const cfg = loadConfig();
const db = new Db(cfg.dataDir);

const log = (...a: unknown[]): void => console.log(`[pinax ${new Date().toLocaleTimeString('ja-JP')}]`, ...a);

function lanAddress(): string {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) return ni.address;
    }
  }
  return '127.0.0.1';
}

// 起動ログに出す自分の URL。**書いてあればそれを使う** — lanAddress は最初に見つかった
// IPv4 を拾うだけなので、仮想 NIC を掴むことがある (config.ts の publicUrl)。
// 通知の飛び先はここでは決めない (ハブが名簿の公開 URL で決める)
const appUrl = (cfg.publicUrl || `http://${lanAddress()}:${cfg.port}`).replace(/\/+$/, '');

async function sweep(reason: string): Promise<void> {
  if (!cfg.roots.length) {
    log('蔵書ルートが未設定です。config.json の roots に棚を足してください');
    return;
  }
  log(`スキャン開始 (${reason})`);
  for (const r of await scanAll(db, cfg.roots)) {
    if (r.error) {
      log(`  ${r.rootId}: ${r.error}`);
      continue;
    }
    log(
      `  ${r.rootId}: ${r.filesSeen} ファイル / 作品 +${r.seriesAdded} / 巻 +${r.volumesAdded}` +
        `${r.gone ? ` / 見当たらない ${r.gone}` : ''}${r.baseline ? ' (棚卸し)' : ''} ${Math.round(r.elapsedMs / 100) / 10}秒`
    );
  }
  const pushed = await pushPending(db, cfg);
  if (pushed) log(`  通知 ${pushed} 件`);
}

const server = buildServer(db, cfg);

await server.listen({ port: cfg.port, host: cfg.host });
log(`pinax — Never burn. Remember Alexandria.`);
log(`起動しました ${appUrl}  (蔵書ルート ${cfg.roots.length} 件)`);

if (cfg.scan.onStart) {
  // 起動そのものは待たせない。HTTP を開けてからスキャンに入る
  void sweep('起動時').catch((e) => log('スキャンに失敗:', (e as Error).message));
}

let timer: NodeJS.Timeout | null = null;
if (cfg.scan.intervalMinutes > 0) {
  timer = setInterval(() => {
    void sweep('定期').catch((e) => log('スキャンに失敗:', (e as Error).message));
  }, cfg.scan.intervalMinutes * 60_000);
}

/**
 * 表紙は少しずつ埋める。まとめて 500 作品ぶん取りに行くと相手に迷惑がかかるので、
 * 5 分ごとに少しだけ進める。**進み具合は covers 表そのものが持つ**ので、
 * 落ちても次の起動から続きになる。
 *
 * 2 段ある。順番に意味がある:
 *  1. **作品**を回って書誌を取り直し、表紙の抜けを埋める。まだ一度も聞いていない
 *     作品が先 (棚の一覧の見た目に直結する)。手元の巻の表紙が揃った作品は外す (enrich.ts の seriesSettled)
 *  2. 作品の中で抜けている**巻**を埋める (作品を開いた時の歯抜けを埋める)
 *
 * 1 を先にするのは、棚に 1 枚も絵の無い作品が残っている状態の方が目に痛いから。
 */
async function fillCovers(): Promise<void> {
  const rs = await fillMissingCovers(db, cfg, { seriesLimit: 3, coverBudgetPerSeries: 20 });
  const done = rs.filter((r) => r.coversWritten > 0);
  if (done.length) log(`表紙(作品) ${done.map((r) => `${r.label}(${r.coversWritten}枚)`).join(', ')}`);

  // 鍵や接続元 IP の間違いは、残りを回しても全部同じ理由で落ちる。ここで切り上げる
  const stopped = rs.find((r) => r.stopped);
  if (stopped) {
    log(`打ち切りました: ${stopped.error}`);
    return;
  }

  const v = await fillVolumeCovers(db, cfg, { limit: 20 });
  if (v.written) {
    const by = Object.entries(v.byProvider).map(([k, n]) => `${k} ${n}`).join(' / ');
    log(`表紙(巻) ${v.written}/${v.tried}枚 (${by})  作品 ${v.seriesTouched} 件を貼り直し`);
  }
  // 鍵・接続元 IP・1 日の上限。**黙って止まらせない** — 放っておくと
  // 「なぜか表紙が増えない」とだけ見えて原因に辿り着けない
  if (v.stopError) log(`打ち切りました: ${v.stopError}`);
}

const coverTimer = setInterval(() => {
  void fillCovers().catch((e) => log('表紙の取得に失敗:', (e as Error).message));
}, 5 * 60_000);

// ハブが落ちていて渡せなかった通知を、次の巡回 (既定 3 時間後) まで待たせない
const notifyTimer = setInterval(() => {
  void pushPending(db, cfg)
    .then((n) => n && log(`通知 ${n} 件 (送り直し)`))
    .catch((e) => log('通知に失敗:', (e as Error).message));
}, 5 * 60_000);

const shutdown = async (sig: string): Promise<void> => {
  log(`${sig} を受け取りました。終了します`);
  if (timer) clearInterval(timer);
  clearInterval(coverTimer);
  clearInterval(notifyTimer);
  try {
    await server.close();
  } finally {
    db.close();
  }
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
