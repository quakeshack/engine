import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import * as Def from '../../source/engine/common/Def.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';
import ServerSavegame from '../../source/engine/server/ServerSavegame.ts';
import Cvar from '../../source/engine/common/Cvar.ts';
import { SpawnStopped, createServerStoppingAtMapLoad, createTestServer, useRealmStateOf } from '../support/fixtures.ts';
import type { ServerDependencies } from '../../source/engine/server/ServerDependencies.ts';
import type { ServerSaveState } from '../../source/engine/common/ServerController.ts';

/**
 * Builds a server with one connected player, ready to be saved.
 * @param [options] what to change
 * @returns the server
 */
function createSavableServer({ active = true, maxclients = 1, health = 100 }: { active?: boolean; maxclients?: number; health?: number } = {}): ReturnType<typeof createTestServer> {
  const sv = createTestServer();
  const player = { classname: 'player', health, serialize: () => ({ health }) };

  sv.server.active = active;
  sv.server.mapname = 'e1m1';
  sv.server.gameVersion = '1.0.0';
  sv.server.time = 12.5;
  sv.server.lightstyles = ['m'];
  // The savegame calls the serializer of the game and asks each edict whether it is free.
  sv.server.gameAPI = { serialize: () => ({ globals: true }) } as unknown as ReturnType<typeof createTestServer>['server']['gameAPI'];
  sv.server.edicts = [{ entity: null, isFree: () => true }] as unknown as ServerEdict[];
  sv.server.num_edicts = 1;
  sv.svs.maxclients = maxclients;
  // A spawned client is enough: the savegame reads its state, spawn parameters and the entity of its edict.
  sv.svs.clients = [{ state: ServerClient.STATE.SPAWNED, spawn_parms: 'parms', edict: { entity: player } }] as unknown as ServerClient[];

  return sv;
}

void describe('ServerSavegame.capture', () => {
  void test('collects the state of the running game', () => {
    const result = ServerSavegame.capture(createSavableServer());

    assert.equal(result.ok, true);
    assert.equal(result.state.version, Def.gamestateVersion);
    assert.equal(result.state.gameversion, '1.0.0');
    assert.equal(result.state.mapname, 'e1m1');
    assert.equal(result.state.time, 12.5);
    assert.equal(result.state.spawn_parms, 'parms');
    assert.deepEqual(result.state.globals, { globals: true });
    assert.deepEqual(result.state.edicts, [null]);
    assert.equal(result.state.num_edicts, 1);
  });

  void test('gives a reason when no game runs', () => {
    assert.deepEqual(ServerSavegame.capture(createSavableServer({ active: false })), { ok: false, reason: 'Not playing a local game.' });
  });

  void test('refuses multiplayer games', () => {
    assert.deepEqual(ServerSavegame.capture(createSavableServer({ maxclients: 4 })), { ok: false, reason: 'Can\'t save multiplayer games.' });
  });

  void test('refuses a dead player', () => {
    assert.deepEqual(ServerSavegame.capture(createSavableServer({ health: 0 })), { ok: false, reason: 'Can\'t savegame with a dead player' });
  });

  void test('can be sent between threads', () => {
    const result = ServerSavegame.capture(createSavableServer());

    assert.deepEqual(structuredClone(result), result);
  });
});

void describe('ServerSavegame.restore', () => {
  /**
   * @param spawns whether the map can be spawned
   * @returns a server that records what happens to it
   */
  function createRestoringServer(spawns: boolean): { sv: ReturnType<typeof createTestServer>, shutdowns: Array<boolean | undefined>, warnings: string[] } {
    const shutdowns: Array<boolean | undefined> = [];
    const warnings: string[] = [];
    const sv = createTestServer({
      con: { Print() {}, DPrint() {}, PrintWarning: (text: string) => warnings.push(text), PrintError() {}, PrintSuccess() {}, StartCapturing() {}, StopCapturing: () => '' },
    });

    sv.SpawnServer = () => Promise.resolve(spawns);
    sv.ShutdownServer = (crash?: boolean) => { shutdowns.push(crash); };

    return { sv, shutdowns, warnings };
  }

  const state = Object.freeze({
    version: Def.gamestateVersion, gameversion: '1.0.0', spawn_parms: null, mapname: 'e1m1', time: 1, lightstyles: [], globals: {}, cvars: [], edicts: [], num_edicts: 0,
  });

  void test('fails with a host error and shuts the server down when the map cannot be spawned', async () => {
    const { sv, shutdowns } = createRestoringServer(false);

    await assert.rejects(ServerSavegame.restore(sv, state, 'quick.json'), (error: Error) => error.name === 'HostError' && /Couldn't load map e1m1 for save game quick\.json/.test(error.message));
    assert.deepEqual(shutdowns, [false]);
  });

  void test('fails with a host error when the savegame belongs to another game version', async () => {
    const { sv, shutdowns } = createRestoringServer(true);

    sv.server.gameVersion = '2.0.0';

    await assert.rejects(ServerSavegame.restore(sv, state, 'quick.json'), /Game is version 1\.0\.0, not 2\.0\.0/);
    assert.deepEqual(shutdowns, [false]);
  });

  void test('puts a saved value of a latched variable in effect for the map it starts, while a map runs', async () => {
    const sv = createServerStoppingAtMapLoad();
    const restoreRealmState = useRealmStateOf(sv);
    const rounds = new Cvar('hw_rounds', '10', Cvar.FLAG.LATCH | Cvar.FLAG.GAME | Cvar.FLAG.SERVER);

    try {
      // The map of the savegame does not exist here; the variables are set and applied before it would be loaded.
      await assert.rejects(ServerSavegame.restore(sv, { ...state, cvars: [['hw_rounds', '4']] }, 'quick.json'), SpawnStopped);

      assert.equal(rounds.string, '4');
      assert.equal(rounds.pending, null);
    } finally {
      restoreRealmState();
      Cvar.Shutdown();
    }
  });

  void describe('model indexes', () => {
    /** A restored entity: the fields the restore reads, filled from the savegame by `deserialize`. */
    interface RestoredEntity {
      classname: string;
      model: string | null;
      modelindex: number;
      solid: number;
      serialize(): object;
      deserialize(data: object): void;
    }

    /**
     * Restores a savegame of one entity into a map whose spawn functions precached `freshList`.
     * @returns The restored entity, the precache list afterwards, the server's loading flag and the loads started.
     */
    async function restoreOne(freshList: string[], saved: { model: string | null; modelindex: number }): Promise<{ entity: RestoredEntity; list: string[]; loading: boolean; loads: string[] }> {
      const loads: string[] = [];
      const sv = createTestServer({
        // The restore only starts loads; nothing here needs them to finish.
        mod: { ForNameAsync: (name: string) => { loads.push(name); return new Promise(() => {}); } } as unknown as ServerDependencies['mod'],
      });
      const entity: RestoredEntity = {
        classname: 'monster_late',
        model: null,
        modelindex: 0,
        solid: 0,
        serialize: () => ({}),
        deserialize(data: object) {
          Object.assign(this, data);
        },
      };

      sv.SpawnServer = () => {
        sv.server.gameVersion = '1.0.0';
        sv.server.loading = false;
        sv.server.modelPrecache = [...freshList];
        sv.server.modelPrecacheFlags = freshList.map(() => 0);
        sv.server.models = freshList.map(() => null);
        // The restore reads the game's entity factory and globals, and asks each edict to take its entity and link.
        sv.server.gameAPI = { prepareEntity: () => entity, deserialize() {} } as unknown as ReturnType<typeof createTestServer>['server']['gameAPI'];
        sv.server.edicts = [{ entity: null, isFree: () => false, freeEdict() {}, linkEdict() {} }] as unknown as ServerEdict[];
        sv.svs.clients = [{ spawn_parms: null }] as unknown as ServerClient[];

        return Promise.resolve(true);
      };

      const savedEdict = ['monster_late', saved] as unknown as ServerSaveState['edicts'][number];

      await ServerSavegame.restore(sv, { ...state, edicts: [savedEdict], num_edicts: 1 }, 'quick.json');

      return { entity, list: sv.server.modelPrecache, loading: sv.server.loading, loads };
    }

    void test('a model the game precached during play before the save is precached again, and the index names it', async () => {
      // The saved index 3 was the late model's; in the fresh list 3 does not exist, it would have drawn nothing or another model.
      const { entity, list, loading, loads } = await restoreOne(['', 'maps/e1m1.bsp', 'progs/player.mdl'], { model: 'progs/late.mdl', modelindex: 3 });

      assert.deepEqual(list, ['', 'maps/e1m1.bsp', 'progs/player.mdl', 'progs/late.mdl']);
      assert.equal(entity.modelindex, 3);
      assert.deepEqual(loads, ['progs/late.mdl']);
      assert.equal(loading, false);
    });

    void test('a model that sits elsewhere in the fresh list gets its index from its name', async () => {
      const { entity, loads } = await restoreOne(['', 'maps/e1m1.bsp', 'progs/ogre.mdl', 'progs/player.mdl'], { model: 'progs/player.mdl', modelindex: 2 });

      assert.equal(entity.modelindex, 3);
      assert.deepEqual(loads, []);
    });

    void test('a brush model missing from the fresh list is precached too, which during play would be refused', async () => {
      const { entity, list } = await restoreOne(['', 'maps/e1m1.bsp'], { model: 'maps/b_bh100.bsp', modelindex: 5 });

      assert.equal(list[2], 'maps/b_bh100.bsp');
      assert.equal(entity.modelindex, 2);
    });

    void test('an entity hidden with index 0 stays hidden, whatever model name it keeps', async () => {
      const { entity, list } = await restoreOne(['', 'maps/e1m1.bsp'], { model: 'progs/late.mdl', modelindex: 0 });

      assert.equal(entity.modelindex, 0);
      assert.deepEqual(list, ['', 'maps/e1m1.bsp']);
    });
  });

  void test('warns about a saved cvar that does not exist any more and goes on', async () => {
    const { sv, warnings } = createRestoringServer(false);

    await assert.rejects(ServerSavegame.restore(sv, { ...state, cvars: [['gone_cvar', '1']] }, 'quick.json'));
    assert.deepEqual(warnings, ['Saved cvar gone_cvar not found, skipping\n']);
  });
});
