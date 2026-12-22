import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

import Cvar from '../../source/engine/common/Cvar.ts';
import type { SzBuffer } from '../../source/engine/network/MSG.ts';
import type Server from '../../source/engine/server/Server.ts';
import type ServerHost from '../../source/engine/server/ServerHost.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';
import type { ServerDependencies } from '../../source/engine/server/ServerDependencies.ts';

import { moveType } from '../../source/shared/Defs.ts';

import { createTestServer, createTestServerHost } from '../support/fixtures.ts';

/** The milliseconds each part of the scripted frame takes on the scripted clock. */
const COST = { CheckForNewClients: 1, RunClients: 3, physics: 5, RunScheduledGameCommands: 0.5, sendClientMessages: 2 };

/**
 * Builds a server host whose frame parts only advance a scripted clock, each by its {@link COST}, with `sv_speeds`
 * registered and set as given. With `realPhysics` the physics loop is the real one, for the test to fill in.
 * @returns The host, its server and what it printed.
 */
function createTimedHost(speeds: number, { realPhysics = false }: { realPhysics?: boolean } = {}): { serverHost: ServerHost, sv: Server, prints: string[], advance: (milliseconds: number) => void } {
  const prints: string[] = [];
  let clock = 1000.0;
  const advance = (milliseconds: number) => { clock += milliseconds; };

  mock.method(performance, 'now', () => clock);

  const con = { Print(text: string) { prints.push(text); }, DPrint() {}, PrintWarning() {}, PrintError() {}, PrintSuccess() {}, StartCapturing() {}, StopCapturing: () => '' };
  const sv = createTestServer({ con: con as ServerDependencies['con'] });
  const clear = () => {};

  sv.speeds.register();
  Cvar.FindVar('sv_speeds')!.set(speeds);

  // The frame hands the time step to the game and clears the two datagrams.
  sv.server.gameAPI = { frametime: 0 } as Server['server']['gameAPI'];
  sv.server.datagram = { clear } as unknown as SzBuffer;
  sv.server.expedited_datagram = { clear } as unknown as SzBuffer;
  sv.server.active = true;
  sv.svs.maxclients = 2;
  sv.CheckForNewClients = () => { clock += COST.CheckForNewClients; };
  sv.RunClients = () => { clock += COST.RunClients; };
  if (!realPhysics) {
    sv.physics.physics = () => { clock += COST.physics; };
  }

  sv.RunScheduledGameCommands = () => { clock += COST.RunScheduledGameCommands; };
  sv.messages.sendClientMessages = () => {
    clock += COST.sendClientMessages;
    sv.speeds.countDatagram(100);
    sv.speeds.countDatagram(300);
  };

  return { ...createTestServerHost({ server: sv }), prints, advance };
}

void describe('ServerSpeeds', () => {
  beforeEach(() => {
    Cvar.Shutdown();
  });

  afterEach(() => {
    mock.restoreAll();
    Cvar.Shutdown();
  });

  void test('gives each part of a frame its own time, and the frame the sum', () => {
    const { serverHost, sv } = createTimedHost(1);

    serverHost.ServerFrame(0.05, 0.0);

    // players: none in this frame; other: the new connections (1) and the commands waiting for the frame (0.5)
    assert.deepEqual([...sv.speeds.lastFrame.sections], [COST.RunClients, 0, COST.physics, COST.sendClientMessages, 1.5]);
    assert.equal(sv.speeds.lastFrame.total, 11.5);
    assert.equal(sv.speeds.lastFrame.datagrams, 2);
    assert.equal(sv.speeds.lastFrame.datagramBytes, 400);
  });

  void test('gives the players\' thinks and movement their own section, out of the physics', () => {
    const { serverHost, sv, advance } = createTimedHost(1, { realPhysics: true });
    // the world, which only thinks, and a player
    const edicts = [
      { isFree: () => false, isClient: () => false, entity: { movetype: moveType.MOVETYPE_NONE } },
      { isFree: () => false, isClient: () => true },
    ];

    sv.server.edicts = edicts as unknown as ServerEdict[]; // only asked what they are
    sv.server.num_edicts = edicts.length;
    // the game's frame, the world's think and the player's movement take their time
    sv.server.gameAPI = { frametime: 0, time: 0, force_retouch: 0, startFrame() { advance(2); } } as unknown as Server['server']['gameAPI'];
    sv.physics.runThink = () => { advance(1); return true; };
    sv.clientPhysics.physicsClient = () => { advance(4); };

    serverHost.ServerFrame(0.05, 0.0);

    // physics: the game's frame (2) and the world's think (1)
    assert.deepEqual([...sv.speeds.lastFrame.sections], [COST.RunClients, 4, 3, COST.sendClientMessages, 1.5]);
  });

  void test('prints the averages once a second', () => {
    const { serverHost, sv, prints } = createTimedHost(1);
    const edicts = [false, true, false].map((free) => ({ isFree: () => free }));

    sv.server.edicts = edicts as unknown as ServerEdict[]; // only asked whether they are free
    sv.server.num_edicts = edicts.length;

    // The first frame starts the period, the 20 after it fill a second.
    for (let frame = 0; frame <= 20; frame++) {
      serverHost.ServerFrame(0.05, frame * 0.05);
    }

    assert.deepEqual(prints, [
      'sv_speeds: 20 frames, 11.50 ms per frame (messages 3.00, players 0.00, physics 5.00, sends 2.00, other 1.50)\n'
      + '  edicts 2 in use of 3, 200 bytes per client datagram, 0 entity updates waiting\n',
    ]);
  });

  void test('measures and prints nothing while off', () => {
    const { serverHost, sv, prints } = createTimedHost(0);

    for (let frame = 0; frame <= 40; frame++) {
      serverHost.ServerFrame(0.05, frame * 0.05);
    }

    assert.deepEqual(prints, []);
    assert.equal(sv.speeds.lastFrame.total, 0);
    assert.equal(sv.speeds.lastFrame.datagrams, 0);
  });
});
