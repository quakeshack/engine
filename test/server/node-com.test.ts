import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import NodeCOM from '../../source/engine/server/Com.ts';

/**
 * Runs a callback with a dedicated server COM whose only game directory is `id1` in a fresh temporary directory, which
 * is the working directory while the callback runs: the server resolves its files under `data/` relative to it.
 * @param callback test callback, given the COM, the directory its files land in and what it printed
 * @returns resolves once the callback is done and the directory is gone
 */
async function withGameDirectory(callback: (com: NodeCOM, gameDirectory: string, prints: string[]) => Promise<void>): Promise<void> {
  const previousDirectory = process.cwd();
  const root = mkdtempSync(join(tmpdir(), 'node-com-'));
  const gameDirectory = join(root, 'data', 'id1');

  const prints: string[] = [];

  mkdirSync(gameDirectory, { recursive: true });
  process.chdir(root);

  try {
    const com = new NodeCOM({
      con: { Print() {}, DPrint() {}, PrintWarning() {}, PrintError() {}, PrintSuccess() {} },
      sys: { Print(text: string) { prints.push(text); }, FloatTime: () => 0 },
      buildConfig: () => undefined,
      urls: () => undefined,
    });

    await com.AddGameDirectory('id1');
    await callback(com, gameDirectory, prints);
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

void describe('NodeCOM.LoadOptionalFile', () => {
  // Regression: only LoadFile searched the dedicated server's game directories and packs, LoadOptionalFile fell through
  // to the browser's stores, which a dedicated server does not have, so it never found anything (an image sprite's
  // sidecar, for one).
  void test('finds a file in the game directory', async () => {
    await withGameDirectory(async (com, gameDirectory) => {
      mkdirSync(join(gameDirectory, 'gfx'));
      writeFileSync(join(gameDirectory, 'gfx', 'flame.gif.json'), '{}');

      assert.equal(await com.LoadOptionalTextFile('gfx/flame.gif.json'), '{}');
    });
  });

  void test('prints nothing for a file that is not there, which LoadFile reports', async () => {
    await withGameDirectory(async (com, _gameDirectory, prints) => {
      assert.equal(await com.LoadOptionalFile('gfx/missing.json'), null);
      assert.deepEqual(prints, []);

      assert.equal(await com.LoadFile('gfx/missing.json'), null);
      assert.equal(prints.length, 1);
    });
  });
});
