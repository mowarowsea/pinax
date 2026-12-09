import fs from 'node:fs';
import path from 'node:path';

/**
 * 共通部品の写しが、platform-kit の本体とずれていないかを調べる。
 *
 * 各システムのテストから呼び、**ずれていたらテストを落とす** (呼び方は同じフォルダの CLAUDE.md)。
 * 写しを直したまま本体へ戻し忘れても、本体を直したまま他のシステムへのプルを忘れても、
 * 次にどこかでテストを回した時に気づけるようにするため。
 *
 * 本体が見つからない所 (platform-kit が手元に無いクラウドのセッションなど) では比べない。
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
