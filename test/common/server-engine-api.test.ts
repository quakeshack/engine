import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import Cmd from '../../source/engine/common/Cmd.ts';
import Vector from '../../source/shared/Vector.ts';
import Cvar from '../../source/engine/common/Cvar.ts';
import { GameFlavors } from '../../source/engine/common/GameApiSupport.ts';
import { ServerEdict } from '../../source/engine/server/Edict.ts';
import { ServerEngineAPI } from '../../source/engine/server/ServerEngineAPI.ts';
import type Server from '../../source/engine/server/Server.ts';
import type { ServerEntity } from '../../source/shared/ServerEntity.ts';
import { createTestServer } from '../support/fixtures.ts';
import { HostError } from '../../source/engine/common/Errors.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import { PrecacheKind, PrecacheMessage, type ReceivedPrecache } from '../../source/engine/network/PrecacheMessage.ts';
import { ModelPrecacheFlags } from '../../source/shared/ModelPrecacheFlags.ts';
import type { ServerDependencies } from '../../source/engine/server/ServerDependencies.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';

/**
 * Puts edicts with the given class names on a test server, edict 0 first; `null` leaves an edict free.
 * @returns The edicts, by number.
 */
function populateEdicts(server: Server, classnames: Array<string | null>): ServerEdict[] {
  const edicts = classnames.map((classname, num) => {
    const edict = new ServerEdict(num, server);

    // The finders read the entity's fields only.
    edict.entity = { classname } as unknown as ServerEntity;
    edict.free = classname === null;

    return edict;
  });

  server.server.edicts = edicts;
  server.server.num_edicts = edicts.length;

  return edicts;
}

void describe('ServerEngineAPI', () => {
  void describe('ownership', () => {
    void test('every server has its own engine API instance', () => {
      const first = createTestServer();
      const second = createTestServer();

      assert.ok(first.engineAPI instanceof ServerEngineAPI);
      assert.notEqual(first.engineAPI, second.engineAPI);
    });

    void test('answers from the server it was built for', () => {
      const first = createTestServer();
      const second = createTestServer();

      first.svs.maxclients = 4;
      second.svs.maxclients = 1;

      assert.equal(first.engineAPI.maxPlayers, 4);
      assert.equal(second.engineAPI.maxPlayers, 1);
    });

    void test('hands out the event bus of the server it belongs to', () => {
      const server = createTestServer();

      assert.equal(server.engineAPI.eventBus, server.server.eventBus);
    });
  });

  void describe('game edition', () => {
    void test('registered data has no flavors', () => {
      const server = createTestServer({ gameEdition: () => ({ registered: true, hipnotic: false, rogue: false }) });

      assert.equal(server.engineAPI.registered, true);
      assert.deepEqual(server.engineAPI.gameFlavors, []);
    });

    void test('shareware data is flagged as such', () => {
      const server = createTestServer({ gameEdition: () => ({ registered: false, hipnotic: false, rogue: false }) });

      assert.equal(server.engineAPI.registered, false);
      assert.deepEqual(server.engineAPI.gameFlavors, [GameFlavors.shareware]);
    });

    void test('mission packs are reported as flavors', () => {
      const hipnotic = createTestServer({ gameEdition: () => ({ registered: true, hipnotic: true, rogue: false }) });
      const rogue = createTestServer({ gameEdition: () => ({ registered: true, hipnotic: false, rogue: true }) });

      assert.deepEqual(hipnotic.engineAPI.gameFlavors, [GameFlavors.hipnotic]);
      assert.deepEqual(rogue.engineAPI.gameFlavors, [GameFlavors.rogue]);
    });

    void test('is read when asked, not when the server was built', () => {
      let edition = { registered: false, hipnotic: false, rogue: false };
      const server = createTestServer({ gameEdition: () => edition });

      assert.equal(server.engineAPI.registered, false);

      edition = { registered: true, hipnotic: false, rogue: false };

      assert.equal(server.engineAPI.registered, true);
    });

    void test('does not accumulate flavors across reads', () => {
      const server = createTestServer({ gameEdition: () => ({ registered: false, hipnotic: true, rogue: false }) });

      void server.engineAPI.gameFlavors;

      assert.equal(server.engineAPI.gameFlavors.length, 2);
    });
  });

  void describe('RegisterCvar', () => {
    void test('marks the variable as owned by the game and the server', () => {
      const server = createTestServer();
      const name = 'test_server_engine_api_cvar';

      try {
        const cvar = server.engineAPI.RegisterCvar(name, '1', Cvar.FLAG.ARCHIVE);

        assert.equal(cvar.flags, Cvar.FLAG.ARCHIVE | Cvar.FLAG.GAME | Cvar.FLAG.SERVER);
        assert.equal(server.engineAPI.GetCvar(name), cvar);
      } finally {
        Cvar.FindVar(name)?.free();
      }
    });
  });

  void describe('console', () => {
    void test('prints through the console of its server', () => {
      const printed: Array<[string, string]> = [];
      const server = createTestServer({
        con: {
          Print: (text: string) => printed.push(['print', text]),
          DPrint: (text: string) => printed.push(['debug', text]),
          PrintWarning: (text: string) => printed.push(['warning', text]),
          PrintError: (text: string) => printed.push(['error', text]),
          PrintSuccess() {},
          StartCapturing() {},
          StopCapturing: () => '',
        },
      });

      server.engineAPI.ConsolePrint('a');
      server.engineAPI.ConsoleDebug('b');
      server.engineAPI.ConsoleWarning('c');
      server.engineAPI.ConsoleError('d');

      assert.deepEqual(printed, [['print', 'a'], ['debug', 'b'], ['warning', 'c'], ['error', 'd']]);
    });
  });

  void describe('FindByFieldAndValue', () => {
    void test('walks a QuakeC find chain: each match after the one before, free edicts left out, then null', () => {
      const server = createTestServer();
      const edicts = populateEdicts(server, ['worldspawn', 'door', null, 'light', 'door']);
      const engineAPI = server.engineAPI;

      const first = engineAPI.FindByFieldAndValue('classname', 'door');
      const second = engineAPI.FindByFieldAndValue('classname', 'door', first);
      const third = engineAPI.FindByFieldAndValue('classname', 'door', second);

      assert.equal(first, edicts[1]);
      assert.equal(second, edicts[4]);
      assert.equal(third, null);
    });

    void test('finds the world when asked from the start', () => {
      const server = createTestServer();
      const edicts = populateEdicts(server, ['worldspawn', 'door']);

      assert.equal(server.engineAPI.FindByFieldAndValue('classname', 'worldspawn'), edicts[0]);
    });
  });

  void describe('IterateByFieldAndValue', () => {
    void test('sees a match spawned while the walk runs', () => {
      const server = createTestServer();
      const edicts = populateEdicts(server, ['worldspawn', 'door', null]);
      const seen: number[] = [];

      for (const edict of server.engineAPI.IterateByFieldAndValue('classname', 'door')) {
        seen.push(edict.num);

        // The body spawns a second door, as a trigger's use can: a lazy walk reaches it.
        edicts[2].free = false;
        edicts[2].entity = { classname: 'door' } as unknown as ServerEntity;
      }

      assert.deepEqual(seen, [1, 2]);
    });
  });

  void describe('ChangeLevel', () => {
    /**
     * Asks a test server's game API for a level change.
     * @returns What the request left in the command buffer.
     */
    function requestChangelevel(server: Server): string {
      const previousText = Cmd.text;
      Cmd.text = '';

      try {
        server.engineAPI.ChangeLevel('e1m2');
        return Cmd.text;
      } finally {
        Cmd.text = previousText;
      }
    }

    void test('a running server queues the level change', () => {
      const server = createTestServer();
      server.server.active = true;

      assert.equal(requestChangelevel(server), 'changelevel e1m2\n');
    });

    void test('a server that is not running queues none', () => {
      const server = createTestServer();
      server.server.active = false;

      assert.equal(requestChangelevel(server), '');
    });
  });

  void describe('PrecacheSound', () => {
    void test('records a sound once', () => {
      const server = createTestServer();

      server.engineAPI.PrecacheSound('misc/null.wav');
      server.engineAPI.PrecacheSound('misc/null.wav');

      assert.deepEqual(server.server.soundPrecache, ['misc/null.wav']);
    });

    void test('during play, announces a new sound to every connected client and nobody else', () => {
      const server = createTestServer();
      const connected = { state: ServerClient.STATE.CONNECTED, message: new SzBuffer(64) };
      const connecting = { state: ServerClient.STATE.CONNECTING, message: new SzBuffer(64) };

      // The announcement reads only the state and the reliable message of each client.
      server.svs.clients = [connected, connecting] as unknown as ServerClient[];
      server.server.soundPrecache = [''];
      server.server.loading = false;

      server.engineAPI.PrecacheSound('misc/null.wav');
      server.engineAPI.PrecacheSound('misc/null.wav');

      connected.message.beginReading();
      assert.equal(connected.message.readByte(), Protocol.svc.precache);
      assert.deepEqual(PrecacheMessage.read(connected.message), { kind: PrecacheKind.sound, index: 1, name: 'misc/null.wav', flags: 0 });
      assert.equal(connected.message.readcount, connected.message.cursize, 'announced once');
      assert.equal(connecting.message.cursize, 0);
    });

    void test('a sound that would be number 256 is refused, since sound messages carry the index as a byte', () => {
      const server = createTestServer();

      server.server.soundPrecache = ['', ...Array.from({ length: 255 }, (_unused, index) => `s${index}.wav`)];

      assert.throws(() => { server.engineAPI.PrecacheSound('one-too-many.wav'); }, HostError);
      assert.equal(server.server.soundPrecache.length, 256);
    });
  });

  void describe('SpawnAmbientSound', () => {
    void test('while the map loads, goes into the signon every client reads when it connects', () => {
      const server = createTestServer();

      server.server.soundPrecache = ['', 'ambience/hum1.wav'];
      server.server.loading = true;

      assert.equal(server.engineAPI.SpawnAmbientSound(new Vector(1, 2, 3), 'ambience/hum1.wav', 0.5, 3), true);

      server.server.signon.beginReading();
      assert.equal(server.server.signon.readByte(), Protocol.svc.spawnstaticsound);
    });

    void test('is refused while the map runs, since the signon never reaches the clients already connected', () => {
      const server = createTestServer();

      server.server.soundPrecache = ['', 'ambience/hum1.wav'];
      server.server.loading = false;

      assert.throws(() => { server.engineAPI.SpawnAmbientSound(new Vector(1, 2, 3), 'ambience/hum1.wav', 0.5, 3); }, HostError);
      assert.equal(server.server.signon.cursize, 0);
    });
  });

  void describe('PrecacheModel', () => {
    interface ModelScene {
      readonly server: Server;
      /** The reliable message of the one connected client. */
      readonly message: SzBuffer;
    }

    /**
     * Builds a running server with one connected client and a model cache whose loads never finish.
     * @returns The server and its client's reliable message.
     */
    function createModelScene(): ModelScene {
      // PrecacheModel only starts loads; nothing here needs them to finish.
      const server = createTestServer({ mod: { ForNameAsync: () => new Promise(() => {}) } as unknown as ServerDependencies['mod'] });
      const message = new SzBuffer(256);

      // The announcement reads only the state and the reliable message of each client.
      server.svs.clients = [{ state: ServerClient.STATE.SPAWNED, message }] as unknown as ServerClient[];
      server.server.modelPrecache = ['', 'maps/start.bsp'];
      server.server.modelPrecacheFlags = [0, 0];
      server.server.models = [null, null];
      server.server.loading = false;

      return { server, message };
    }

    /**
     * @returns The announcements in a reliable message.
     */
    function announcementsIn(message: SzBuffer): ReceivedPrecache[] {
      const announcements: ReceivedPrecache[] = [];

      message.beginReading();

      while (message.readcount < message.cursize) {
        assert.equal(message.readByte(), Protocol.svc.precache);
        announcements.push(PrecacheMessage.read(message));
      }

      return announcements;
    }

    void test('during play, announces a new model with its hints', () => {
      const { server, message } = createModelScene();

      server.engineAPI.PrecacheModel('progs/ogre.mdl', { playerColors: true });

      assert.deepEqual(announcementsIn(message), [
        { kind: PrecacheKind.model, index: 2, name: 'progs/ogre.mdl', flags: ModelPrecacheFlags.playerColors },
      ]);
    });

    void test('while the map loads, announces nothing: the clients get the list in serverdata', () => {
      const { server, message } = createModelScene();

      server.server.loading = true;
      server.engineAPI.PrecacheModel('progs/ogre.mdl');

      assert.equal(message.cursize, 0);
      assert.deepEqual(server.server.modelPrecache, ['', 'maps/start.bsp', 'progs/ogre.mdl']);
    });

    void test('announces a model again when a later precache changes its hints, not for collision geometry', () => {
      const { server, message } = createModelScene();

      server.engineAPI.PrecacheModel('progs/ogre.mdl', { sidecar: false });
      server.engineAPI.PrecacheModel('progs/ogre.mdl', { sidecar: false, meshCollision: true });
      server.engineAPI.PrecacheModel('progs/ogre.mdl', { sidecar: false, playerColors: true });

      assert.deepEqual(announcementsIn(message).map(({ flags }) => flags), [
        ModelPrecacheFlags.noSidecar,
        ModelPrecacheFlags.noSidecar | ModelPrecacheFlags.playerColors,
      ]);
    });

    void test('refuses a brush model during play, which the clients could not light, and takes it while the map loads', () => {
      const { server, message } = createModelScene();

      assert.throws(() => { server.engineAPI.PrecacheModel('maps/b_bh100.bsp'); }, HostError);
      assert.deepEqual(server.server.modelPrecache, ['', 'maps/start.bsp']);
      assert.equal(message.cursize, 0);

      server.server.loading = true;
      server.engineAPI.PrecacheModel('maps/b_bh100.bsp');
      assert.equal(server.server.modelPrecache[2], 'maps/b_bh100.bsp');
    });

    void test('a model that would be number 256 is refused, since entity updates carry the index as a byte', () => {
      const { server } = createModelScene();

      server.server.loading = true;
      server.server.modelPrecache = ['', ...Array.from({ length: 255 }, (_unused, index) => `m${index}.mdl`)];

      assert.throws(() => { server.engineAPI.PrecacheModel('one-too-many.mdl'); }, HostError);
      assert.equal(server.server.modelPrecache.length, 256);
    });
  });
});
