import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import NodeCOM from '../../source/engine/server/Com.ts';

/**
 * Runs a callback with a dedicated server COM whose only game directory is `id1` in a fresh temporary directory, which
 * is the working directory while the callback runs: the server resolves its files under `data/` relative to it.
 * @param callback test callback, given the COM and the directory its files land in
 * @returns resolves once the callback is done and the directory is gone
 */
async function withGameDirectory(callback: (com: NodeCOM, gameDirectory: string) => Promise<void>): Promise<void> {
  const previousDirectory = process.cwd();
  const root = mkdtempSync(join(tmpdir(), 'node-com-'));
  const gameDirectory = join(root, 'data', 'id1');

  mkdirSync(gameDirectory, { recursive: true });
  process.chdir(root);

  try {
    const com = new NodeCOM({
      con: { Print() {}, DPrint() {}, PrintWarning() {}, PrintError() {}, PrintSuccess() {} },
      sys: { Print() {}, FloatTime: () => 0 },
      buildConfig: () => undefined,
      urls: () => undefined,
    });

    await com.AddGameDirectory('id1');
    await callback(com, gameDirectory);
  } finally {
    process.chdir(previousDirectory);
    rmSync(root, { recursive: true, force: true });
  }
}

void describe('NodeCOM.WriteFile', () => {
  // Regression: the dedicated server wrote all of `data` and ignored `len`. A recorded demo hands over its whole
  // buffer, which grows in 16 KiB steps, with `len` saying how much of it is the demo.
  void test('writes exactly len bytes of a larger buffer', async () => {
    await withGameDirectory(async (com, gameDirectory) => {
      assert.equal(await com.WriteFile('Demo.dem', new Uint8Array([1, 2, 3, 0, 0, 0]), 3), true);

      assert.deepEqual([...readFileSync(join(gameDirectory, 'demo.dem'))], [1, 2, 3]);
    });
  });
});
