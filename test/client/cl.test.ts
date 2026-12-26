import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createCvarStub } from '../support/cvarStub.ts';

import CL from '../../source/engine/client/CL.ts';
import Cmd from '../../source/engine/common/Cmd.ts';
import * as Def from '../../source/engine/common/Def.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import { solid } from '../../source/shared/Defs.ts';
import Vector from '../../source/shared/Vector.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import { MoveVars, PM_TYPE, Pmove, type PhysEnt } from '../../source/engine/common/Pmove.ts';
import type ClientDemos from '../../source/engine/client/ClientDemos.ts';
import { ClientPlayerState } from '../../source/engine/client/ClientMessages.ts';
import { createBrushWorldModel, createPmoveBoxEntity } from '../support/fixtures.ts';
import clientCvars from '../../source/engine/client/ClientCvars.ts';
import { clientPmove } from '../../source/engine/client/ClientPhysics.ts';
import { clientStaticState } from '../../source/engine/client/ClientState.ts';
import { installEngineMocks } from '../support/withEngineMocks.ts';

void describe('CL.AppendChatMessage', () => {
  void test('publishes chat messages without a legacy engine HUD fallback', () => {
    const publishedMessages: unknown[][] = [];

    const unsubscribe = eventBus.subscribe('client.chat.message', (name, message, direct) => {
      publishedMessages.push([name, message, direct]);
    });

    try {
      CL.AppendChatMessage('Ranger', 'Ready?', false);
      CL.AppendChatMessage('Ranger', 'Go.', true);

      assert.deepEqual(publishedMessages, [
        ['Ranger', 'Ready?', false],
        ['Ranger', 'Go.', true],
      ]);
    } finally {
      unsubscribe();
    }
  });
});

void describe('CL.PredictMove', () => {
  void test('skips prediction during intermission instead of replaying gravity/collision from the frozen server origin', () => {
    // Regression test: the server freezes the player entity on intermission
    // (movetype none, fixed origin) and stops sending origin updates for it.
    // Nothing previously stopped the client from continuing to queue move
    // commands and replay them through Pmove, which has no notion of
    // intermission and would keep applying gravity/collision from the fixed
    // base every frame — producing visible camera jitter.
    const previousNopred = clientCvars.nopred;
    const previousIntermission = CL.state.intermission;
    const previousViewentity = CL.state.viewentity;
    const previousMoveSequence = CL.state.moveSequence;
    const previousAckedMoveSequence = CL.state.acknowledgedMoveSequence;
    const previousPredicted = CL.state.predicted;

    const restoreEngineMocks = installEngineMocks({ Host: { realtime: 42.0 } });

    clientCvars.nopred = createCvarStub(0);
    CL.state.intermission = 1;
    CL.state.viewentity = 1;
    // 3 unacknowledged commands pending — prediction would normally replay them.
    CL.state.moveSequence = 5;
    CL.state.acknowledgedMoveSequence = 2;

    const playerEntity = CL.state.playerentity;
    playerEntity!.origin.setTo(100.0, 200.0, 300.0);

    try {
      CL.PredictMove();

      assert.equal(CL.state.predicted, false);
      assert.deepEqual([...playerEntity!.origin], [100.0, 200.0, 300.0]);
    } finally {
      restoreEngineMocks();
      clientCvars.nopred = previousNopred;
      CL.state.intermission = previousIntermission;
      CL.state.viewentity = previousViewentity;
      CL.state.moveSequence = previousMoveSequence;
      CL.state.acknowledgedMoveSequence = previousAckedMoveSequence;
      CL.state.predicted = previousPredicted;
      CL.state.clientEntities.clear();
    }
  });
});

void describe('CL.PredictUsercmd', () => {
  void test('seeded with a SPECTATOR pmType flies freely instead of falling like a grounded player', () => {
    // Regression test: pmType used to never be set on the client (only
    // pmFlags/pmTime/oldbuttons were synced from the server), so client
    // prediction always ran ordinary gravity/collision movement even for a
    // noclip/spectating player, causing heavy jitter against the server's
    // correct free-fly simulation. pmType is now seeded from
    // CL.state.ackedPmType via `from.pmType` (see CL.PredictMove).
    //
    // A second bug then masked the fix: PredictUsercmd used to also set
    // `pmove.dead` from a legacy health stat that nothing in the protocol
    // ever filled, so it was always true and silently forced pmType back to
    // DEAD inside move(), overriding the seeded SPECTATOR value. The
    // `pmove.dead` assertion below catches its return.

    const pmove = new Pmove().newPlayerMove();

    const from = new ClientPlayerState(pmove);
    from.origin.setTo(0.0, 0.0, 100.0);
    from.velocity.clear();
    from.pmType = PM_TYPE.SPECTATOR;

    const to = new ClientPlayerState(pmove);

    const cmd = new Protocol.UserCmd();
    cmd.msec = 50; // stay under the 50ms split threshold for a single direct move()
    cmd.upmove = 200; // fly straight up

    CL.PredictUsercmd(pmove, from, to, cmd);

    assert.equal(pmove.dead, false);
    assert.equal(to.pmType, PM_TYPE.SPECTATOR);
    assert.ok(to.origin[2] > from.origin[2], `expected the spectator to fly upward, got z=${to.origin[2]}`);
  });
});

const clientDemos = { demoplayback: false };

void describe('CL.SetUpPlayerPrediction', () => {
  /**
   * @param callback test body run with a save/restore of the pmove and worldmodel state.
   */
  function withRestoredPmoveState(callback: () => void) {
    const previousNopred = clientCvars.nopred;
    const previousWorldmodel = CL.state.worldmodel;
    const previousPhysents = [...clientPmove.physents];
    // demo playback is what the demo player says; this test is about prediction, so a stand-in says it
    clientDemos.demoplayback = false;
    // The static state only keeps the demo subsystem; the test sets its playback flag.
    clientStaticState.bindClientDemos(clientDemos as ClientDemos);

    try {
      callback();
    } finally {
      clientCvars.nopred = previousNopred;
      CL.state.worldmodel = previousWorldmodel;
      clientStaticState.bindClientDemos(null as unknown as ClientDemos);
      clientPmove.physents.length = 0;
      clientPmove.physents.push(...previousPhysents);
      CL.state.clientEntities.clear();
    }
  }

  void test('clears pmove entities and skips setup when nopred is enabled', () => {
    withRestoredPmoveState(() => {
      clientCvars.nopred = createCvarStub(1);
      clientPmove.physents.length = 0;
      clientPmove.physents.push({} as PhysEnt, {} as PhysEnt, {} as PhysEnt); // pretend a previous setup left entities behind

      CL.SetUpPlayerPrediction();

      assert.equal(clientPmove.physents.length, 1, 'clearEntities() should truncate back down to just the world slot');
    });
  });

  void test('clears pmove entities and skips setup during demo playback', () => {
    withRestoredPmoveState(() => {
      clientCvars.nopred = createCvarStub(0);
      clientDemos.demoplayback = true;
      clientPmove.physents.length = 0;
      clientPmove.physents.push({} as PhysEnt, {} as PhysEnt, {} as PhysEnt);

      CL.SetUpPlayerPrediction();

      assert.equal(clientPmove.physents.length, 1, 'clearEntities() should truncate back down to just the world slot');
    });
  });

  void test('does nothing further when physents are empty and no worldmodel is available yet', () => {
    withRestoredPmoveState(() => {
      clientCvars.nopred = createCvarStub(0);
      clientDemos.demoplayback = false;
      CL.state.worldmodel = null;
      clientPmove.physents.length = 0;

      CL.SetUpPlayerPrediction();

      assert.equal(clientPmove.physents.length, 0, 'no worldmodel to seed physents with, so setup should stay skipped');
    });
  });

  void test('lazily applies the pending worldmodel and sets up physents once one becomes available', () => {
    withRestoredPmoveState(() => {
      clientCvars.nopred = createCvarStub(0);
      clientDemos.demoplayback = false;
      CL.state.clientEntities.clear();
      CL.state.worldmodel = createBrushWorldModel({ halfExtents: [32, 32, 32] });
      clientPmove.physents.length = 0;

      CL.SetUpPlayerPrediction();

      assert.equal(clientPmove.physents.length, 1, 'setWorldmodel() should populate physent[0] for the world, with no other entities to add');
    });
  });

  /**
   * Sets prediction up for a player at the origin with a monster to its side.
   * @param options.distance How far away the monster stands.
   * @param options.pending How many commands of 50 ms the server has not acknowledged.
   * @param options.speed The player's speed towards the monster.
   * @returns The edict numbers of the entities the player is predicted against.
   */
  function collect({ distance, pending, speed = 0 }: { distance: number, pending: number, speed?: number }): Array<number | null> {
    let collected: Array<number | null> = [];
    const { viewentity, moveSequence, acknowledgedMoveSequence } = CL.state;
    const movevars = clientPmove.movevars;

    withRestoredPmoveState(() => {
      const { clientEntities, cmdBuffer } = CL.state;

      clientCvars.nopred = createCvarStub(0);
      clientEntities.clear();
      clientPmove.movevars = new MoveVars();
      clientPmove.setWorldmodel(createBrushWorldModel({ halfExtents: [32, 32, 32] }));
      CL.state.viewentity = 1;
      // across the wrap of the 8 bit sequence number
      CL.state.acknowledgedMoveSequence = 254;
      CL.state.moveSequence = (254 + pending) & 0xff;

      for (const slot of cmdBuffer) {
        slot.cmd.msec = 50;
      }

      CL.state.playerentity!.msg_velocity[0].setTo(speed, 0, 0);

      const monster = createPmoveBoxEntity({ origin: new Vector(distance, 0, 0), mins: new Vector(-16, -16, -24), maxs: new Vector(16, 16, 40), num: 2 });

      monster.solid = solid.SOLID_SLIDEBOX;
      clientEntities.entities[2] = monster;

      try {
        CL.SetUpPlayerPrediction();
        collected = clientPmove.physents.slice(1).map((physent) => physent.edictId);
      } finally {
        clientPmove.movevars = movevars;
        Object.assign(CL.state, { viewentity, moveSequence, acknowledgedMoveSequence });
      }
    });

    return collected;
  }

  void test('collects the entities the pending commands can reach', () => {
    assert.deepEqual(collect({ distance: 100, pending: 1 }), [2]);
    assert.deepEqual(collect({ distance: 1500, pending: 1 }), []);
    // the reach has to cover all the commands together, not only the last, and the speed the player already has
    assert.deepEqual(collect({ distance: 1500, pending: 20 }), [2]);
    assert.deepEqual(collect({ distance: 1500, pending: 6, speed: 0 }), []);
    assert.deepEqual(collect({ distance: 1500, pending: 6, speed: 4000 }), [2]);
  });

  void test('collects nothing when there is no command to predict', () => {
    assert.deepEqual(collect({ distance: 100, pending: 0 }), []);
  });
});

void describe('CL.Record_f', () => {
  // Regression: `record <demoname>` without a map arms the recording before connecting. It ran the command "map undefined".
  void test('starts recording without running a map command when no map is given', (t) => {
    const recordings: [string, number][] = [];
    const executedCommands: string[] = [];
    const previousState = CL.cls.state;

    t.mock.method(Cmd, 'ExecuteString', (text: string) => { executedCommands.push(text); });
    t.mock.method(CL, 'StartRecording', (demoname: string, track: number) => { recordings.push([demoname, track]); });
    CL.cls.state = Def.clientConnectionState.disconnected;

    try {
      new CL.Record_f().run('armed');
      assert.deepEqual(executedCommands, []);

      new CL.Record_f().run('on-a-map', 'e1m1', '4');
      assert.deepEqual(executedCommands, ['map e1m1']);

      assert.deepEqual(recordings, [['armed', 0], ['on-a-map', 4]]);
    } finally {
      CL.cls.state = previousState;
    }
  });
});
