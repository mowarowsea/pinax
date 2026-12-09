import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkKitCopy } from './kit/drift.js';

// src/kit は共通部品 platform-kit の写し。本体とずれたまま置いておかない (src/kit/CLAUDE.md)
test('共通部品の写し (src/kit) が platform-kit の本体とずれていない', (t) => {
  const r = checkKitCopy(fileURLToPath(new URL('./kit/', import.meta.url)));
  if (!r.kitDir) {
    t.skip('platform-kit が手元に無いので比べない');
    return;
  }
  if (r.problem) assert.fail(r.problem);
});
