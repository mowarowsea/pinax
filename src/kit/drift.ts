import fs from 'node:fs';
import path from 'node:path';

/**
 * 写しが本物とずれていないかを調べる。写しは 3 種類ある。
 *
 * - 共通部品の写し (`src/kit`) … platform-kit の本体と比べる (checkKitCopy)
 * - よそのサービスの API の約束の写し (`src/peers/<名前>.ts`) … 提供する側のリポジトリにある
 *   本物 (`src/contract/<名前>.ts`) と比べる (checkPeerCopy)
 * - 共通の配色の写し (画面を配る所の `theme.css`) … platform-kit の `theme/theme.css` と比べる
 *   (checkThemeCopy)
 *
 * 各システムのテストから呼び、**ずれていたらテストを落とす** (呼び方は同じフォルダの CLAUDE.md)。
 * 写しを直したまま本物へ戻し忘れても、本物を直したまま他のシステムへのプルを忘れても、
 * 次にどこかでテストを回した時に気づけるようにするため。
 *
 * 本物が見つからない所 (手元にリポジトリが無いクラウドのセッションなど) では比べない。
 * 改行コード (CRLF / LF) の違いは無視する。git の autocrlf で、写しごとに変わるため。
 *
 * platform-kit (自作サービスの共通部品) の 1 ファイル。各システムには写しで置いてある。
 * 直す時は、同じフォルダの CLAUDE.md の手順で全システムへ届けること。
 */

/** 本体の目印。package.json の name がこれのフォルダを本体とみなす */
const KIT_PACKAGE_NAME = 'platform-kit';

export interface KitDrift {
  /** 中身が違うファイル */
  changed: string[];
  /** 本体にだけあるファイル */
  missing: string[];
  /** 写しにだけあるファイル */
  extra: string[];
}

export interface KitCheck {
  /** 比べた本体の src。見つからなかった時は null で、何も比べていない */
  kitDir: string | null;
  drift: KitDrift;
  /** ずれの説明 (テストの失敗メッセージにそのまま使える)。ずれていなければ null */
  problem: string | null;
}

/**
 * 写しのフォルダを本体と比べる。
 *
 * @param copyDir 写しのフォルダ (`<システム>/src/kit` など)
 * @param kitDir 本体の src。省けば findKitSource で探す
 */
export function checkKitCopy(copyDir: string, kitDir: string | null = findKitSource(copyDir)): KitCheck {
  const drift: KitDrift = { changed: [], missing: [], extra: [] };
  if (!kitDir) return { kitDir: null, drift, problem: null };

  // 末尾の区切り (`…\src\kit\`) を落として、メッセージに出す形をそろえる
  const copy = path.resolve(copyDir);
  const kit = path.resolve(kitDir);
  const kitFiles = listFiles(kit);
  const copyFiles = listFiles(copy);
  for (const name of kitFiles) {
    if (!copyFiles.includes(name)) drift.missing.push(name);
    else if (!sameText(path.join(kit, name), path.join(copy, name))) drift.changed.push(name);
  }
  for (const name of copyFiles) {
    if (!kitFiles.includes(name)) drift.extra.push(name);
  }
  return { kitDir: kit, drift, problem: explain(drift, copy, kit) };
}

/**
 * 本体の src を探す。
 *
 * 環境変数 PLATFORM_KIT_DIR (platform-kit のフォルダ) があれば、まずそれを見る。
 * 無ければ写しの場所から親をさかのぼり、`<親>/platform-kit` が本体になっている所を探す。
 * `C:\Users\seamo\pinax\src\kit` からなら `C:\Users\seamo\platform-kit` に行き着く。
 * worktree (`…\pinax\.claude\worktrees\<名前>\src\kit`) からでも同じ所に行き着く。
 */
export function findKitSource(copyDir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const roots: string[] = [];
  if (env.PLATFORM_KIT_DIR) roots.push(path.resolve(env.PLATFORM_KIT_DIR));
  for (let dir = path.resolve(copyDir); ; dir = path.dirname(dir)) {
    roots.push(path.join(dir, 'platform-kit'));
    if (path.dirname(dir) === dir) break;
  }
  const root = roots.find(isKitRoot);
  return root ? path.join(root, 'src') : null;
}

function isKitRoot(root: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { name?: unknown };
    return pkg.name === KIT_PACKAGE_NAME && fs.statSync(path.join(root, 'src')).isDirectory();
  } catch {
    return false;
  }
}

/** フォルダの中のファイルを、そのフォルダからの相対パス (区切りは /) で並べる。フォルダが無ければ空 */
function listFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  const walk = (sub: string): void => {
    for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile()) files.push(rel);
    }
  };
  walk('');
  return files.sort();
}

function sameText(a: string, b: string): boolean {
  const read = (file: string): string => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return read(a) === read(b);
}

// ---- よそのサービスの API の約束の写し -------------------------------------------

/** API の約束の本物がある所 */
export interface PeerSource {
  /** 提供する側のリポジトリのフォルダ名 (`pinax`、`PowerDowner`) */
  repo: string;
  /** そのリポジトリの中での本物の場所 (`src/contract/pinax.ts`) */
  file: string;
}

export interface PeerCheck {
  /** 比べた本物。提供する側のリポジトリが見つからなかった時は null で、何も比べていない */
  sourceFile: string | null;
  /** ずれの説明 (テストの失敗メッセージにそのまま使える)。ずれていなければ null */
  problem: string | null;
}

/**
 * よそのサービスの API の約束の写しを、提供する側の本物と比べる。
 *
 * @param copyFile 写しのファイル (`<システム>/src/peers/pinax.ts` など)
 * @param source 本物がある所
 * @param repoDir 提供する側のリポジトリ。省けば findPeerRepo で探す
 */
export function checkPeerCopy(
  copyFile: string,
  source: PeerSource,
  repoDir: string | null = findPeerRepo(copyFile, source.repo),
): PeerCheck {
  if (!repoDir) return { sourceFile: null, problem: null };
  const copy = path.resolve(copyFile);
  const real = path.resolve(repoDir, source.file);
  if (!fs.existsSync(real)) {
    return {
      sourceFile: real,
      problem: [
        `提供する側に API の約束の本物が見つかりません: ${real}`,
        '本物を動かした・名前を変えたのなら、この写しの場所と、写しを見張るテストの指す先も合わせてください。',
      ].join('\n'),
    };
  }
  if (fs.existsSync(copy) && sameText(real, copy)) return { sourceFile: real, problem: null };
  return {
    sourceFile: real,
    problem: [
      fs.existsSync(copy)
        ? 'API の約束の写しが、提供する側の本物とずれています。'
        : 'API の約束の写しがありません。',
      `  写し: ${copy}`,
      `  本物: ${real}`,
      'この写しを直したのなら、同じ変更を本物 (提供する側) に入れて、提供する側で型検査とテストを',
      '通してから、写しを持つ全システムへ上書きしてください。本物の方が新しいなら、本物の中身で',
      'この写しを上書きしてください。手順は写しの頭のコメントと、共通部品の CLAUDE.md にあります。',
    ].join('\n'),
  };
}

/**
 * 提供する側のリポジトリを探す。写しの場所から親をさかのぼり、`<親>/<repo>` に package.json が
 * ある所。`C:\Users\seamo\DryEyes\backend\src\peers\pinax.ts` からなら `C:\Users\seamo\pinax`。
 * worktree (`…\DryEyes\.claude\worktrees\<名前>\backend\src\peers`) からでも同じ所に行き着く。
 */
export function findPeerRepo(copyFile: string, repo: string): string | null {
  for (let dir = path.dirname(path.resolve(copyFile)); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, repo);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (path.dirname(dir) === dir) return null;
  }
}

// ---- 共通の配色 (theme.css) の写し --------------------------------------------------

/** 共通の配色の本体の、platform-kit のフォルダの中での場所 */
export const THEME_FILE = 'theme/theme.css';

/**
 * theme.css が読み込む字のファイル。写しにも theme.css の隣の fonts/ に同じ物を置く
 * (url(fonts/...) は theme.css からの相対で引かれるため)。ライセンスの文書は本体にだけ置く
 */
export const THEME_FONTS = ['dm-sans-latin-wght.woff2', 'jetbrains-mono-latin-wght.woff2'];

export interface ThemeCheck {
  /** 比べた本体。platform-kit が見つからなかった時は null で、何も比べていない */
  themeFile: string | null;
  /** ずれの説明 (テストの失敗メッセージにそのまま使える)。ずれていなければ null */
  problem: string | null;
}

/**
 * 共通の配色 (theme.css と、その隣の fonts/ の字) の写しを、platform-kit の本体と比べる。
 * 写しは画面を配る所 (pinax なら `public/theme.css` と `public/fonts/`) に置くので、`src/kit` とは別に比べる。
 *
 * @param copyFile 写しの theme.css
 * @param kitDir 本体の src。省けば写しの場所から findKitSource で探す
 */
export function checkThemeCopy(
  copyFile: string,
  kitDir: string | null = findKitSource(path.dirname(path.resolve(copyFile))),
): ThemeCheck {
  if (!kitDir) return { themeFile: null, problem: null };
  const copy = path.resolve(copyFile);
  const real = path.join(path.dirname(path.resolve(kitDir)), THEME_FILE);
  const where = [`  写し: ${copy}`, `  本体: ${real}`];
  let head: string | null = null;
  if (!fs.existsSync(real)) head = '共通の配色の本体が見つかりません。';
  else if (!fs.existsSync(copy)) head = '共通の配色 (theme.css) の写しがありません。';
  else if (!sameText(real, copy)) head = '共通の配色 (theme.css) の写しが、platform-kit の本体とずれています。';
  else {
    // 字は中身をそのまま比べる (改行コードの話は無いので、バイト列で見る)
    const bad = THEME_FONTS.filter((f) => {
      const a = path.join(path.dirname(real), 'fonts', f);
      const b = path.join(path.dirname(copy), 'fonts', f);
      return !fs.existsSync(b) || !fs.readFileSync(a).equals(fs.readFileSync(b));
    });
    if (bad.length === 0) return { themeFile: real, problem: null };
    head = `共通の配色の字 (fonts/) の写しが無いか、本体とずれています: ${bad.join(', ')}`;
    where.splice(0, 2, `  写し: ${path.join(path.dirname(copy), 'fonts')}`, `  本体: ${path.join(path.dirname(real), 'fonts')}`);
  }
  return {
    themeFile: real,
    problem: [
      head,
      ...where,
      'この写しを直したのなら、同じ変更を本体に入れて、写しを持つ全システムへ上書きしてください。',
      '本体の方が新しいなら、本体の中身でこの写しを上書きしてください。',
      '写しを持つシステムの一覧は、本体の theme/CLAUDE.md にあります。',
    ].join('\n'),
  };
}

function explain(drift: KitDrift, copyDir: string, kitDir: string): string | null {
  const lines: string[] = [];
  if (drift.changed.length > 0) lines.push(`  中身が違う: ${drift.changed.join(', ')}`);
  if (drift.missing.length > 0) lines.push(`  本体にだけある: ${drift.missing.join(', ')}`);
  if (drift.extra.length > 0) lines.push(`  写しにだけある: ${drift.extra.join(', ')}`);
  if (lines.length === 0) return null;
  return [
    '共通部品の写しが platform-kit の本体とずれています。',
    `  写し: ${copyDir}`,
    `  本体: ${kitDir}`,
    ...lines,
    'この写しを直したのなら、同じ変更を本体にも入れて、全システムへプルしてください。',
    '本体の方が新しいなら、本体の中身でこの写しを上書きしてください (プル)。',
    '手順は写しの中の CLAUDE.md にあります。',
  ].join('\n');
}
