import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { Config } from './config.js';
import { Db } from './db.js';
import { pushPending } from './notify.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinax-notify-'));
const db = new Db(dir);
after(() => db.close());

const cfg = (hubUrl: string) => ({ notify: { hubUrl } }) as unknown as Config;

type Call = { url: string; body: Record<string, unknown> };
function fakeFetch(status: (i: number) => number | 'throw') {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const i = calls.length;
    calls.push({ url, body: JSON.parse(String(init.body)) });
    const s = status(i);
    if (s === 'throw') throw new Error('ECONNREFUSED');
    return new Response('{}', { status: s });
  }) as unknown as typeof fetch;
  return { f, calls };
}

function addSeries(title: string): number {
  const t = new Date().toISOString();
  const r = db.raw
    .prepare(
      `INSERT INTO series (root_id, folder, series_key, title, author, first_seen_at, last_seen_at, updated_at)
       VALUES ('t', ?, ?, ?, '作者', ?, ?, ?)`
    )
    .run(title, title, title, t, t, t);
  return Number(r.lastInsertRowid);
}

test('ハブに渡せたものだけ通知済みにする / 失敗したら残りは次に回す', async () => {
  const a = db.addEvent('volume_added', '作品A', '3巻', null);
  db.addEvent('series_added', '作品B', null, null);
  const { f, calls } = fakeFetch((i) => (i === 0 ? 202 : 'throw'));

  assert.equal(await pushPending(db, cfg('http://hub.test/'), { fetch: f }), 1);
  assert.equal(calls[0].url, 'http://hub.test/api/hub/notify');
  assert.equal(calls[0].body.source, 'pinax');
  // 自分では名乗らない (サービス名はハブが付ける)
  assert.equal(calls[0].body.title, '新刊: 作品A');
  assert.equal(calls[0].body.emoji, '📖');
  assert.equal(calls[0].body.dedupe_key, `pinax:event:${a}`);
  // 作品が分からない時は飛び先も表紙も渡さない (ハブが pinax の頭を開く)
  assert.equal(calls[0].body.click, undefined);
  assert.equal(calls[0].body.attach, undefined);
  // 2 件目は届かなかったので未通知のまま残る
  assert.deepEqual(db.takeUnnotified().map((e) => e.title), ['作品B']);

  // 200 (= 同じ鍵で受け付け済み) も渡せた扱い
  const again = fakeFetch(() => 200);
  assert.equal(await pushPending(db, cfg('http://hub.test'), { fetch: again.f }), 1);
  assert.equal(db.takeUnnotified().length, 0);
});

test('作品が分かれば、作品の画面への相対リンクと代表表紙を付ける', async () => {
  const withCover = addSeries('表紙あり');
  const bare = addSeries('表紙なし');
  const t = new Date().toISOString();
  const cover = db.raw
    .prepare(
      `INSERT INTO covers (series_id, slot, provider, file, content_type, created_at)
       VALUES (?, '', 'ndl', 'abcdef0123456789.png', 'image/png', ?)`
    )
    .run(withCover, t);
  db.addEvent('series_completed', '[作者] 表紙あり', '完結しました', withCover);
  db.addEvent('series_added', '[作者] 表紙なし', '新しい作品が棚に入りました', bare);
  const { f, calls } = fakeFetch(() => 202);

  assert.equal(await pushPending(db, cfg('http://hub.test'), { fetch: f }), 2);
  assert.equal(calls[0].body.emoji, '🏁');
  assert.equal(calls[0].body.click, `#/series/${withCover}`);
  assert.equal(calls[0].body.attach, `/api/covers/${Number(cover.lastInsertRowid)}?v=abcdef012345`);
  assert.equal(calls[0].body.attach_name, 'cover.png');
  // 表紙がまだ無い作品は画像なし
  assert.equal(calls[1].body.emoji, '📚');
  assert.equal(calls[1].body.click, `#/series/${bare}`);
  assert.equal(calls[1].body.attach, undefined);
});

test('ハブを使わない設定なら、送らずに通知済みにする', async () => {
  db.addEvent('volume_added', '作品C', null, null);
  const { f, calls } = fakeFetch(() => 202);
  assert.equal(await pushPending(db, cfg(''), { fetch: f }), 0);
  assert.equal(calls.length, 0);
  assert.equal(db.takeUnnotified().length, 0);
});
