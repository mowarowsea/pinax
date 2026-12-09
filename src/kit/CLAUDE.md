# 共通部品 (platform-kit)

このフォルダの中身は、自作サービスの共通部品 platform-kit の本体
(`C:\Users\seamo\platform-kit\src`) と同じもの。各システムには **写し** で置いてある。
npm のパッケージとしてはつないでいない。写した先で install も変換も要らず、
worktree やクラウドのセッションでもそのまま動くようにするため。

## 写しを持つシステム

| システム | 写しの場所 | 確かめるコマンド |
|---|---|---|
| pinax | `C:\Users\seamo\pinax\src\kit` | `pinax` で `npm run typecheck` と `npm test` |
| PowerDowner | `C:\Users\seamo\PowerDowner\src\kit` | `PowerDowner` で `npm run typecheck` と `npm test` |
| DryEyes | `C:\Users\seamo\DryEyes\backend\src\kit` | `DryEyes\backend` で `npm run typecheck` と `npm test` |

本体は `C:\Users\seamo\platform-kit` で `npm run check` (型検査とテスト)。

| ファイル | 中身 | 使っているシステム |
|---|---|---|
| `hub.ts` | LocalLauncher のハブへの窓口 (通知の中継と名簿) | pinax, PowerDowner |
| `http.ts` | よそのサービスに JSON で聞く下回り (時間切れ・トークン・失敗の言い方) | pinax.ts から |
| `pinax.ts` | 蔵書 pinax への問い合わせ (作品検索・所持判定) と、その API の型 | DryEyes, PowerDowner。pinax は応答の型検査に使う |
| `drift.ts` | 写しが本体とずれていないかの検査 | 全システムのテスト |

## ここを直したら (どのシステムで直しても同じ)

1. **本体に入れる。** 写しで直したなら、同じ変更を本体の `src` にも入れる
   (本体で直したならそのまま)。本体で `npm run check` を回す
2. **全システムにプルする。** 上の表の写しを全部、本体の `src` の中身で上書きする。
   本体で消したファイルは、写しからも消す。一部のシステムにだけ入れて終わらせない
3. **全システムで確かめる。** 表のコマンドを全部回す。落ちたら、そのシステムの側を直す。
   共通部品の方を直すことになったら 1 に戻る
4. **コミットするときは、本体と各システムにそれぞれ。** 各システムでは写しの更新だけで
   1 つのコミットにする (例: 「platform-kit の 1a2b3c4 を取り込んだ (名簿の short_name)」)
5. 動いているサービスが新しい版になるのは、次に再起動した時。急ぐならランチャーで再起動する

各システムのテストには、写しが本体とずれていたら落ちる検査が入っている
(pinax・PowerDowner は `src/kit.test.ts`、DryEyes は `backend/src/__tests__/kit.test.ts`。
中身はこのフォルダの `drift.ts`)。プルのし忘れも、本体への戻し忘れも、
次にそのシステムのテストを回した時にここで分かる。platform-kit が手元に無い所
(クラウドのセッションなど) では、この検査は飛ばされる。

## 書き方の約束

- **Node の標準機能だけで書く。** npm のパッケージを import しない。写した先で install が要らないように
- **どのシステムの設定でも通る書き方にする。** 言語機能は ES2022 まで (DryEyes の tsconfig が ES2022)。
  import は `.js` で終える。enum や namespace のように、型をはがすだけでは消えない書き方は使わない。
  本体の tsconfig がこれを検査している
- **システム固有のことを書かない。** 設定ファイルの読み方・ログの出し方・URL の既定値の決め方は、
  呼ぶ側から引数で渡してもらう
- **投げない。** よそのサービスが落ちていても、呼び出し元の本流を止めない。失敗は戻り値で返す
  (`http.ts` の `ServiceResult` = `{ ok: true, data }` か `{ ok: false, status, error }`)。
  画面に理由を出すために投げたいなら、各システムの側で `if (!r.ok) throw new Error(r.error)` と書く
- **API の型は、提供する側にも使わせる。** 応答の形をここで決めたら、提供するシステム
  (pinax なら `server.ts`) でも `satisfies` で検査する。片方だけ直すと、型検査で止まる
- **呼ぶ側では、型が効く書き方にする。** `...(cond ? {…} : {})` と直に書くと余計な項目の検査が
  効かず、ここで項目の名前を変えても型検査で気づけない。型を付けた変数に一度置く
- **このフォルダに置いたものは全部、全システムに写る。** 本体だけで使うもの (テストなど) は
  本体の `src` の外 (`test/`) に置く
- **写しを持つシステムを増やす時は、** 上の表に足し、そのシステムのテストにずれの検査を足す
  (node:test なら pinax の `src/kit.test.ts`、vitest なら DryEyes の `backend/src/__tests__/kit.test.ts` を写す)
