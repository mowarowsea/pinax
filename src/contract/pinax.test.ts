import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { askOwned, OWN_MAX_PER_REQUEST, searchSeries, type OwnAnswer, type OwnQuery } from './pinax.js';

// pinax の API の約束 (pinax.ts) のうち、よそから pinax に聞く窓口 (searchSeries・askOwned) のテスト。
// 偽の pinax を本物の HTTP で立てて確かめる。pinax 自身の答えの形は、server.ts の satisfies が見る

/** 本物の HTTP で受ける、小さな偽の pinax。受けた要求と本文を handle に渡し、返した json をそのまま答える */
async function fakePinax(handle: (req: http.IncomingMessage, body: string) => { status?: number; json: unknown }) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      const out = handle(req, body);
      res.statusCode = out.status ?? 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function answerFor(q: OwnQuery): OwnAnswer {
  return {
    parsed: { seriesKey: String(q.title), volumeFrom: Number(q.volume), volumeTo: Number(q.volume), unit: '巻' },
    owned: Number(q.volume) % 2 === 0,
    missing: null,
    series: [],
    reason: 'テスト',
  };
}

test('searchSeries: 棚を引いて綴りのまま返す。空の検索語では聞きに行かない', async () => {
  let asked = 0;
  const pinax = await fakePinax((req) => {
    asked++;
    const url = new URL(req.url ?? '', 'http://x');
    assert.equal(url.pathname, '/api/series');
    assert.equal(url.searchParams.get('q'), 'ダリヤ');
    assert.equal(url.searchParams.get('limit'), '8');
    assert.equal(url.searchParams.get('sort'), 'title');
    assert.equal(req.headers.authorization, 'Bearer tok');
    return {
      json: {
        total: 1,
        items: [{
          id: 7, title: '魔導具師ダリヤ ～Dahliya～', author: '甘岸久弥',
          folder: '[甘岸久弥] 魔導具師ダリヤ ～Dahliya～', fileCount: 9,
          shelf: { status: 'behind', label: '続きが出ている — 10〜11巻が未所持' },
        }],
      },
    };
  });
  try {
    const opts = { baseUrl: pinax.baseUrl, token: 'tok', timeoutMs: 2_000 };
    assert.deepEqual(await searchSeries(opts, '  '), { ok: true, data: [] });
    assert.equal(asked, 0);
    assert.deepEqual(await searchSeries(opts, ' ダリヤ '), {
      ok: true,
      data: [{ id: 7, title: '魔導具師ダリヤ ～Dahliya～', author: '甘岸久弥', files: 9, shelf: '続きが出ている — 10〜11巻が未所持' }],
    });
  } finally {
    await pinax.close();
  }
});

test('searchSeries: 棚に届かない時は理由付きの失敗を返す (投げない)', async () => {
  const down = await searchSeries({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 2_000 }, 'x');
  assert.equal(down.ok, false);
  assert.match(!down.ok ? down.error : '', /蔵書 \(pinax\) に接続できません/);
  const unset = await searchSeries({ baseUrl: '' }, 'x');
  assert.match(!unset.ok ? unset.error : '', /未設定/);
});

test(`askOwned: ${OWN_MAX_PER_REQUEST} 件ずつに分けて聞き、聞いた順に並べて返す`, async () => {
  const sizes: number[] = [];
  const pinax = await fakePinax((req, body) => {
    assert.equal(req.url, '/api/own');
    assert.equal(req.method, 'POST');
    const items = (JSON.parse(body) as { items: OwnQuery[] }).items;
    sizes.push(items.length);
    return { json: { answers: items.map(answerFor) } };
  });
  try {
    const queries = Array.from({ length: 450 }, (_, i) => ({ title: 'A', volume: i }));
    const answers = await askOwned({ baseUrl: pinax.baseUrl }, queries);
    assert.deepEqual(sizes, [200, 200, 50]);
    assert.equal(answers.length, 450);
    assert.deepEqual(answers.map((a) => a?.parsed.volumeFrom), queries.map((q) => q.volume));
  } finally {
    await pinax.close();
  }
});

test('askOwned: 聞けなかった分と、数の合わない答えは null にして理由を log に渡す', async () => {
  let call = 0;
  const pinax = await fakePinax((_req, body) => {
    call++;
    const items = (JSON.parse(body) as { items: OwnQuery[] }).items;
    if (call === 1) return { status: 503, json: { error: '棚を触っています (付け替え)' } };
    if (call === 2) return { json: { answers: items.slice(1).map(answerFor) } };
    return { json: { answers: items.map(answerFor) } };
  });
  const logs: string[] = [];
  try {
    const queries = Array.from({ length: 450 }, (_, i) => ({ title: 'A', volume: i }));
    const answers = await askOwned({ baseUrl: pinax.baseUrl, log: (m) => logs.push(m) }, queries);
    assert.equal(answers.length, 450);
    assert.ok(answers.slice(0, 400).every((a) => a === null));
    assert.ok(answers.slice(400).every((a) => a !== null));
    assert.equal(logs.length, 2);
    assert.match(logs[0] ?? '', /所持を聞けませんでした \(蔵書 \(pinax\) が HTTP 503 を返しました: 棚を触っています/);
    assert.match(logs[1] ?? '', /答えの数が合いません \(200 件聞いて 199 件\)/);
  } finally {
    await pinax.close();
  }
});

test('askOwned: 問い合わせ先が未設定なら聞かずに全部 null。空なら何もしない', async () => {
  const logs: string[] = [];
  assert.deepEqual(await askOwned({ baseUrl: '', log: (m) => logs.push(m) }, [{ title: 'a' }, { title: 'b' }]), [null, null]);
  assert.match(logs[0] ?? '', /未設定/);
  assert.deepEqual(await askOwned({ baseUrl: '' }, []), []);
});
