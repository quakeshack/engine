import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import * as Protocol from '../../source/engine/network/Protocol.ts';
import * as Defs from '../../source/shared/Defs.ts';
import { SzBuffer } from '../../source/engine/network/MSG.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';
import { DatagramContents, type EntityDeltaFields } from '../../source/engine/server/DatagramContents.ts';
import { PendingResends } from '../../source/engine/server/PendingResends.ts';
import { ServerEntityState } from '../../source/engine/server/ServerEntityState.ts';
import { ServerMessages } from '../../source/engine/server/ServerMessages.ts';
import { PrecacheKind, PrecacheMessage } from '../../source/engine/network/PrecacheMessage.ts';
import { SoundMessage } from '../../source/engine/network/SoundMessage.ts';
import Vector from '../../source/shared/Vector.ts';
import type Server from '../../source/engine/server/Server.ts';
import type { ServerEdict } from '../../source/engine/server/Edict.ts';
import type { BrushModel, Visibility } from '../../source/engine/common/model/BSP.ts';
import { createTestServer } from '../support/fixtures.ts';
import { assertNear } from '../support/assertions.ts';
import { installEngineMocks } from '../support/withEngineMocks.ts';

/**
 * Installs a minimal server context for delta-entity message tests.
 * @returns The server, and a function that puts the mocked engine parts back.
 */
function installWriteDeltaEntityContext(): { sv: Server; restore: () => void } {
  const restoreEngineMocks = installEngineMocks({
    Con: { Print() {}, DPrint() {}, PrintWarning() {} },
    Host: { frametime: 0.1 },
  });

  const sv = createTestServer();

  sv.server.time = 1;
  sv.server.gameCapabilities = [];
  sv.server.clientEntityFields = {};

  return {
    sv,
    restore: restoreEngineMocks,
  };
}

void describe('ServerMessages.writeDeltaEntity', () => {
  void test('preserves the legacy opaque alpha fallback for falsy alpha values', () => {
    const context = installWriteDeltaEntityContext();

    try {
      const messages = new ServerMessages(context.sv);
      const from = new ServerEntityState(1);
      const to = new ServerEntityState(1);
      const buffer = new SzBuffer(64, 'ServerMessages.writeDeltaEntity alpha fallback');

      to.effects = 7;
      to.alpha = 0;

      assert.equal(messages.writeDeltaEntity(buffer, from, to), true);

      const view = new DataView(buffer.data);
      assert.equal(view.getUint16(0, true), 1);
      assert.equal(view.getUint32(2, true), Protocol.u.effects);
      assert.equal(view.getUint8(6), 7);
      assert.equal(view.getUint8(7), 255);
    } finally {
      context.restore();
    }
  });

  void test('writes scaled alpha bytes when alpha is explicitly set', () => {
    const context = installWriteDeltaEntityContext();

    try {
      const messages = new ServerMessages(context.sv);
      const from = new ServerEntityState(1);
      const to = new ServerEntityState(1);
      const buffer = new SzBuffer(64, 'ServerMessages.writeDeltaEntity alpha scaling');

      to.effects = 5;
      to.alpha = 0.5;

      assert.equal(messages.writeDeltaEntity(buffer, from, to), true);

      const view = new DataView(buffer.data);
      assert.equal(view.getUint8(6), 5);
      assert.equal(view.getUint8(7), Math.floor(0.5 * 255.0));
    } finally {
      context.restore();
    }
  });

  void test('writes extended entity field payloads without a capability flag', () => {
    const context = installWriteDeltaEntityContext();

    try {
      context.sv.server.clientEntityFields = {
        monster_ogre: {
          index: 4,
          fields: ['scale'],
          bitsWriter: 'writeByte',
        },
      };

      const messages = new ServerMessages(context.sv);
      const from = new ServerEntityState(1);
      const to = new ServerEntityState(1);
      const buffer = new SzBuffer(64, 'ServerMessages.writeDeltaEntity extended fields');

      from.classname = 'monster_ogre';
      to.classname = 'monster_ogre';
      to.effects = 2;
      to.extended.scale = 7;

      assert.equal(messages.writeDeltaEntity(buffer, from, to), true);

      const view = new DataView(buffer.data);
      assert.equal(view.getUint8(6), 2);
      assert.equal(view.getUint8(7), 255);
      assert.equal(view.getUint8(8), 4, 'the class the fields belong to');
      assert.equal(view.getUint8(9), 1);
      assert.equal(view.getUint8(10), Protocol.serializableTypes.byte);
      assert.equal(view.getUint8(11), 7);
    } finally {
      context.restore();
    }
  });

  void test('leaves the state it compares against as it was, so a delta that is not sent changes nothing', () => {
    const context = installWriteDeltaEntityContext();

    try {
      const messages = new ServerMessages(context.sv);
      const from = new ServerEntityState(1);
      const to = new ServerEntityState(1);

      // The client holds no think time yet: the interval counts from now (server time 1), 0.1 s, as 25 of 255.
      to.nextthink = 1.1;

      const buffer = new SzBuffer(64, 'ServerMessages.writeDeltaEntity nextthink');

      assert.equal(messages.writeDeltaEntity(buffer, from, to), true);
      assert.equal(from.nextthink, 0);
      assert.equal(new DataView(buffer.data).getUint8(buffer.cursize - 1), Math.floor(0.1 * 255));
    } finally {
      context.restore();
    }
  });
});

void describe('ServerMessages.startParticle', () => {
  void test('still writes once cursize passes the old stale 1009-byte threshold, as long as room remains in the real (16384-byte) buffer', () => {
    const sv = createTestServer();
    const datagram = new SzBuffer(16384, 'test datagram');
    datagram.cursize = 1200; // past the old hardcoded 1009 check, nowhere near the real 16384 capacity

    sv.server.datagram = datagram;

    const cursizeBefore = datagram.cursize;

    sv.messages.startParticle(new Vector(1, 2, 3), new Vector(0, 0, 1), 5, 10);

    assert.ok(datagram.cursize > cursizeBefore);
  });
});

void describe('ServerMessages.startSound', () => {
  /** A spawned client with a controllable PHS membership answer and its own message buffers to inspect after the call. */
  interface FakeClient {
    state: number;
    edict: { isInPXS: (pxs: Visibility) => boolean };
    expedited_message: SzBuffer;
    /** The reliable message. */
    message: SzBuffer;
    isInPXSCalls: Visibility[];
  }

  /**
   * Builds a fake spawned client.
   * @param inPhs Whether `isInPXS` should report this client as reachable.
   * @returns The fake client.
   */
  function createFakeClient(inPhs: boolean): FakeClient {
    const isInPXSCalls: Visibility[] = [];

    return {
      state: ServerClient.STATE.SPAWNED,
      edict: {
        isInPXS(pxs: Visibility) {
          isInPXSCalls.push(pxs);
          return inPhs;
        },
      },
      expedited_message: new SzBuffer(256, 'fake client expedited_message'),
      message: new SzBuffer(256, 'fake client message'),
      isInPXSCalls,
    };
  }

  /**
   * Installs a minimal server context for startSound tests.
   * @param options Fixture overrides.
   * @param options.soundPrecache The server's sound precache list.
   * @param options.clients The clients of the server.
   * @param options.leafnums The leafs the sounding entity is linked into.
   * @param options.num The sounding entity's number.
   * @returns The context handle.
   */
  function installStartSoundContext({ soundPrecache = ['', 'weapons/sgun1.wav'], clients = [], leafnums = [3, 7, 9], num = 5 }: { soundPrecache?: string[]; clients?: FakeClient[]; leafnums?: number[]; num?: number } = {}): {
    sv: Server;
    messages: ServerMessages;
    edict: ServerEdict;
    phsMarker: Visibility;
    getPhsByLeafsCalls: number[][];
    getPhsByPointCalls: Vector[];
    restore: () => void;
  } {
    // The tests only compare the visibility they are handed back by identity, so a marker object stands in for it.
    const phsMarker = { marker: 'phs' } as unknown as Visibility;
    const getPhsByLeafsCalls: number[][] = [];
    const getPhsByPointCalls: Vector[] = [];
    const sv = createTestServer();

    sv.server.datagram = new SzBuffer(2048, 'test datagram');
    sv.server.soundPrecache = [...soundPrecache];
    // Only the two PHS lookups of the world model are called by startSound.
    sv.server.worldmodel = {
      getPhsByLeafs(leafIndices: number[]) {
        getPhsByLeafsCalls.push(leafIndices);
        return phsMarker;
      },
      getPhsByPoint(origin: Vector) {
        getPhsByPointCalls.push(origin);
        return phsMarker;
      },
    } as unknown as BrushModel;
    // The fake clients have the state, edict and message buffer startSound reads.
    sv.svs.clients = clients as unknown as ServerClient[];

    // Only the position, bounds and leafs of the sounding entity are read.
    const edict = {
      num,
      leafnums,
      entity: {
        origin: new Vector(100, 0, 0),
        mins: new Vector(-16, -16, -24),
        maxs: new Vector(16, 16, 32),
      },
    } as unknown as ServerEdict;

    return {
      sv,
      messages: sv.messages,
      edict,
      phsMarker,
      getPhsByLeafsCalls,
      getPhsByPointCalls,
      restore() {},
    };
  }

  void test('sends the sound event only to clients within the sound\'s PHS', () => {
    const nearClient = createFakeClient(true);
    const farClient = createFakeClient(false);
    const context = installStartSoundContext({ clients: [nearClient, farClient] });

    try {
      context.messages.startSound(context.edict, 1, 'weapons/sgun1.wav', 255, 1.0);

      // getPhsByLeafs must be called with the entity's linked leafnums, merging PHS across every
      // leaf it occupies rather than sampling a single point that could land in solid content.
      assert.equal(context.getPhsByLeafsCalls.length, 1);
      assert.deepEqual(context.getPhsByLeafsCalls[0], context.edict.leafnums);

      // Both clients must be checked against the exact same PHS the sound was resolved with.
      assert.equal(nearClient.isInPXSCalls[0], context.phsMarker);
      assert.equal(farClient.isInPXSCalls[0], context.phsMarker);

      // Every spawned client, in or out of PHS, gets an unconditional stopsound first — it's
      // an idempotent no-op client-side, and guarantees a stale looping channel on this exact
      // (entity, channel) pair can never be left orphaned by a PHS miss on the follow-up sound.
      assert.equal(farClient.expedited_message.cursize, 4);
      const farMessage = farClient.expedited_message;
      farMessage.beginReading();
      assert.equal(farMessage.readByte(), Protocol.svc.stopsound);
      assert.equal(farMessage.readByte(), 0); // fieldMask: the entity and channel fit the packed short
      assert.equal(farMessage.readShort(), (context.edict.num << 3) + 1);

      assert.ok(nearClient.expedited_message.cursize > 4);

      const message = nearClient.expedited_message;
      message.beginReading();
      assert.equal(message.readByte(), Protocol.svc.stopsound);
      assert.equal(message.readByte(), 0);
      assert.equal(message.readShort(), (context.edict.num << 3) + 1);
      assert.equal(message.readByte(), Protocol.svc.sound);
      assert.equal(message.readByte(), 0); // fieldMask: volume===255 and attenuation===1.0, so no optional fields
      assert.equal(message.readShort(), (context.edict.num << 3) + 1);
      assert.equal(message.readByte(), 1); // index of 'weapons/sgun1.wav' in soundPrecache
      assert.equal(message.readLong() / 8, 100);
      assert.equal(message.readLong() / 8, 0);
      assert.equal(message.readLong() / 8, 4);
    } finally {
      context.restore();
    }
  });

  void test('an entity above the packed short\'s range stops and plays its sound on its own number', () => {
    // Until protocol 48 the entity and channel went as `num << 3 | channel` in a short: entity 65000 wrapped around.
    const nearClient = createFakeClient(true);
    const context = installStartSoundContext({ clients: [nearClient], num: 65000 });

    try {
      context.messages.startSound(context.edict, 2, 'weapons/sgun1.wav', 255, 1.0);

      const message = nearClient.expedited_message;
      message.beginReading();
      assert.equal(message.readByte(), Protocol.svc.stopsound);
      assert.deepEqual(SoundMessage.readStop(message), { entity: 65000, channel: 2 });
      assert.equal(message.readByte(), Protocol.svc.sound);
      const sound = SoundMessage.readStart(message);
      assert.deepEqual([sound.entity, sound.channel, sound.soundIndex], [65000, 2, 1]);
      assert.equal(message.readcount, message.cursize);
    } finally {
      context.restore();
    }
  });

  void test('falls back to a bbox-center point lookup when the entity has no linked leafnums', () => {
    // Point-only logic entities (e.g. trap_spikeshooter) never set a model, so ServerArea never
    // populates their leafnums. Merging PHS across zero leafs would otherwise silence them for
    // every client, so startSound must fall back to the old point-based lookup in that case.
    const nearClient = createFakeClient(true);
    const context = installStartSoundContext({ clients: [nearClient], leafnums: [] });

    try {
      context.messages.startSound(context.edict, 1, 'weapons/sgun1.wav', 255, 1.0);

      assert.equal(context.getPhsByLeafsCalls.length, 0);
      assert.equal(context.getPhsByPointCalls.length, 1);
      assert.deepEqual([...context.getPhsByPointCalls[0]], [100, 0, 4]);
      assert.equal(nearClient.isInPXSCalls[0], context.phsMarker);
    } finally {
      context.restore();
    }
  });

  void test('a sound started during play without a precache is announced first, and goes reliably after it', () => {
    // Before protocol 47 the sound went into the expedited message and its svc.loadsound into the shared unreliable
    // datagram, which is written after it: the client dropped the sound for an index it did not know yet.
    const nearClient = createFakeClient(true);
    const context = installStartSoundContext({ soundPrecache: [''], clients: [nearClient] });

    try {
      context.sv.server.loading = false;
      context.sv.engineAPI.StartSound(context.edict, 0, 'weapons/newsound.wav', 1.0, 1.0);

      assert.deepEqual(context.sv.server.soundPrecache, ['', 'weapons/newsound.wav']);
      assert.equal(nearClient.expedited_message.cursize, 0);

      const message = nearClient.message;
      message.beginReading();
      assert.equal(message.readByte(), Protocol.svc.precache);
      assert.deepEqual(PrecacheMessage.read(message), { kind: PrecacheKind.sound, index: 1, name: 'weapons/newsound.wav', flags: 0 });
      assert.equal(message.readByte(), Protocol.svc.stopsound);
      SoundMessage.readStop(message);
      assert.equal(message.readByte(), Protocol.svc.sound);
      assert.equal(SoundMessage.readStart(message).soundIndex, 1);
    } finally {
      context.restore();
    }
  });

  void test('a sound precached while the map loaded goes unreliably, with no announcement', () => {
    const nearClient = createFakeClient(true);
    const context = installStartSoundContext({ soundPrecache: [''], clients: [nearClient] });

    try {
      context.sv.server.loading = true;
      context.sv.engineAPI.PrecacheSound('weapons/newsound.wav');
      context.sv.server.loading = false;
      context.sv.engineAPI.StartSound(context.edict, 0, 'weapons/newsound.wav', 1.0, 1.0);

      assert.equal(nearClient.message.cursize, 0);
      nearClient.expedited_message.beginReading();
      assert.equal(nearClient.expedited_message.readByte(), Protocol.svc.stopsound);
      SoundMessage.readStop(nearClient.expedited_message);
      assert.equal(nearClient.expedited_message.readByte(), Protocol.svc.sound);
    } finally {
      context.restore();
    }
  });
});

void describe('ServerMessages.writeDeltaEntity attachment', () => {
  /**
   * Writes the delta between two states.
   * @param from The first state's attachment.
   * @param to The second state's attachment.
   * @returns Whether anything was written, the buffer and its size.
   */
  function write(from: { parent: number; tag: number }, to: { parent: number; tag: number }): { wrote: boolean; view: DataView; size: number } {
    const context = installWriteDeltaEntityContext();

    try {
      const messages = new ServerMessages(context.sv);
      const before = new ServerEntityState(3);
      const after = new ServerEntityState(3);
      const buffer = new SzBuffer(64, 'ServerMessages.writeDeltaEntity attachment');

      before.attachmentParent = from.parent;
      before.attachmentTag = from.tag;
      after.attachmentParent = to.parent;
      after.attachmentTag = to.tag;

      const wrote = messages.writeDeltaEntity(buffer, before, after);

      return { wrote, view: new DataView(buffer.data), size: buffer.cursize };
    } finally {
      context.restore();
    }
  }

  void test('sends nothing while the entity stays attached to the same tag, which is every frame of a held weapon', () => {
    assert.equal(write({ parent: 1, tag: 4 }, { parent: 1, tag: 4 }).wrote, false);
  });

  void test('sends the parent as an unsigned short and the tag as a signed short after the flag word', () => {
    const { wrote, view, size } = write({ parent: 0, tag: -1 }, { parent: 300, tag: 12 });

    assert.equal(wrote, true);
    assert.equal(view.getUint32(2, true), Protocol.u.attachment, 'the bit is above 16, so the word has to be 32 bits wide');
    assert.equal(view.getUint16(6, true), 300);
    assert.equal(view.getInt16(8, true), 12);
    assert.equal(size, 2 + 4 + 2 + 2);
  });

  void test('sends the change of tag alone, as when the parent switches to a model with the tag elsewhere', () => {
    const { view } = write({ parent: 1, tag: 4 }, { parent: 1, tag: 9 });

    assert.equal(view.getUint16(6, true), 1);
    assert.equal(view.getInt16(8, true), 9);
  });

  void test('sends a detach as parent 0, with the tag -1 the origin of the parent also has', () => {
    const { wrote, view } = write({ parent: 1, tag: 4 }, { parent: 0, tag: -1 });

    assert.equal(wrote, true);
    assert.equal(view.getUint16(6, true), 0);
    assert.equal(view.getInt16(8, true), -1);
  });
});

void describe('ServerMessages.writeDeltaEntity sequence block', () => {
  /**
   * Writes the delta between two states.
   * @param change What differs in the second state.
   * @param before What the first state was, if not the default.
   * @returns Whether anything was written, the buffer and its size.
   */
  function write(change: Partial<Pick<ServerEntityState, 'sequence' | 'animtime' | 'framerate' | 'frame'>>, before: Partial<Pick<ServerEntityState, 'sequence' | 'animtime' | 'framerate'>> = {}): { wrote: boolean; view: DataView; size: number } {
    const context = installWriteDeltaEntityContext();

    try {
      const messages = new ServerMessages(context.sv);
      const from = new ServerEntityState(3);
      const to = new ServerEntityState(3);
      const buffer = new SzBuffer(64, 'ServerMessages.writeDeltaEntity sequence');

      Object.assign(from, before);
      Object.assign(to, before, change);

      const wrote = messages.writeDeltaEntity(buffer, from, to);

      return { wrote, view: new DataView(buffer.data), size: buffer.cursize };
    } finally {
      context.restore();
    }
  }

  void test('sends nothing for an entity that plays no sequence, which is what every entity of a game that does not know them is', () => {
    assert.equal(write({}).wrote, false);
  });

  void test('names the one field that differs, and writes just that', () => {
    const sequence = write({ sequence: 2 });
    const start = write({ animtime: 12.5 });
    const speed = write({ framerate: 0.5 });

    for (const written of [sequence, start, speed]) {
      assert.equal(written.view.getUint32(2, true), Protocol.u.sequence, 'the bit is above 16, so the word has to be 32 bits wide');
    }

    assert.equal(sequence.view.getUint8(6), Protocol.sequenceField.sequence);
    assert.equal(sequence.size, 2 + 4 + 1 + 2);
    assert.equal(start.view.getUint8(6), Protocol.sequenceField.animtime);
    assert.equal(start.size, 2 + 4 + 1 + 4);
    assert.equal(speed.view.getUint8(6), Protocol.sequenceField.framerate);
    assert.equal(speed.size, 2 + 4 + 1 + 4);
  });

  void test('writes a signed short, then the floats, in the order the client reads them', () => {
    const { view, size } = write({ sequence: 2, animtime: 12.5, framerate: 0.5 });

    assert.equal(size, 2 + 4 + 1 + 2 + 4 + 4);
    assert.equal(view.getUint16(0, true), 3, 'the entity number');
    assert.equal(view.getUint8(6), Protocol.sequenceField.sequence | Protocol.sequenceField.animtime | Protocol.sequenceField.framerate);
    assert.equal(view.getInt16(7, true), 2);
    assert.equal(view.getFloat32(9, true), 12.5);
    assert.equal(view.getFloat32(13, true), 0.5);
  });

  void test('never sends a start time the game did not set, so the client keeps its own stamp', () => {
    // animtime stays null for a game whose entities have no such member; a sequence change alone must not carry one
    const { view, size } = write({ sequence: 3 }, { animtime: null });

    assert.equal(view.getUint8(6), Protocol.sequenceField.sequence);
    assert.equal(size, 2 + 4 + 1 + 2);
  });

  void test('sends an unchanged start time only once: a game that keeps setting the same one costs nothing', () => {
    assert.equal(write({ animtime: 4 }, { animtime: 4 }).wrote, false);
  });

  void test('writes the "no sequence" a game sets back as -1, not as 65535', () => {
    const { view } = write({ sequence: -1 }, { sequence: 4 });

    assert.equal(view.getInt16(7, true), -1);
  });

  void test('combines with the other fields of the update, which follow in the order the client reads them', () => {
    const { view } = write({ frame: 9, sequence: 1 });

    assert.equal(view.getUint32(2, true), Protocol.u.frame | Protocol.u.sequence);
    assert.equal(view.getUint8(6), 9, 'the frame comes first');
    assert.equal(view.getUint8(7), Protocol.sequenceField.sequence, 'then the sequence block');
    assert.equal(view.getInt16(8, true), 1);
  });
});

void describe('ServerMessages.writeEntitiesToClient', () => {
  /** What the server believes one client holds, by edict number, as `ServerClient` keeps it. */
  interface FakeClient {
    entityUpdatesPending: number;
    entityUpdateWaits: number[];
    readonly resends: PendingResends;
    getEntityState(num: number): ServerEntityState;
  }

  /** What a test drives the writer with. */
  interface Context {
    messages: ServerMessages;
    clientEdict: ServerEdict;
    client: FakeClient;
    /** The three entities that are sent, by edict number: the client (1), one in leaf 5 (2), one in leaf 9 (3). */
    edicts: ServerEdict[];
    /** Every warning the server printed. */
    warnings: string[];
    reveal: (leafs: number[]) => void;
    setEdictCount: (count: number) => void;
  }

  /**
   * Builds an edict linked into the given leaves.
   * @param num The edict number.
   * @param leafnums The leaves it is linked into.
   * @returns The edict.
   */
  function createEdict(num: number, leafnums: number[]): ServerEdict {
    // Only what the PVS pass and the state copy read: free or not, attachment, PVS membership and the entity fields.
    return {
      num,
      attachmentParent: null,
      isFree: () => false,
      isInPXS: (pvs: Visibility) => pvs.areRevealed(leafnums),
      attachmentTagIndex: () => -1,
      entity: {
        classname: 'test',
        model: 'progs/test.mdl',
        modelindex: 1,
        frame: 0,
        colormap: 0,
        skin: 0,
        solid: 0,
        effects: 0,
        alpha: 1,
        nextthink: 0,
        origin: new Vector(num, 0, 0),
        angles: new Vector(),
        velocity: new Vector(),
        mins: new Vector(),
        maxs: new Vector(),
        // The priority reads the middle of the absolute box: every entity starts next to the client.
        absmin: new Vector(num, 0, 0),
        absmax: new Vector(num, 0, 0),
        view_ofs: new Vector(),
      },
    } as unknown as ServerEdict;
  }

  /**
   * Puts the absolute box of an entity, which the priority reads, at a distance from the client, without moving its
   * origin (which would change its update).
   * @param edict The edict.
   * @param x Where along x, the client being at 1.
   */
  function placeAt(edict: ServerEdict, x: number): void {
    edict.entity!.absmin.setTo(x, 0, 0);
    edict.entity!.absmax.setTo(x, 0, 0);
  }

  /**
   * Builds a server with one client (edict 1) and two entities: edict 2 in leaf 5, edict 3 in leaf 9.
   * @returns The messages under test and what drives them.
   */
  function createContext(): Context {
    const warnings: string[] = [];
    const sv = createTestServer({
      con: { Print() {}, DPrint() {}, PrintWarning(message: string) { warnings.push(message); }, PrintError() {}, PrintSuccess() {}, StartCapturing() {}, StopCapturing: () => '' },
    });
    const states = new Map<number, ServerEntityState>();
    const client: FakeClient = {
      entityUpdatesPending: 0,
      entityUpdateWaits: [],
      resends: new PendingResends(),
      getEntityState(num) {
        if (!states.has(num)) {
          states.set(num, new ServerEntityState(num));
        }

        return states.get(num)!;
      },
    };
    let revealed: number[] = [];
    const edicts = [createEdict(0, []), createEdict(1, []), createEdict(2, [5]), createEdict(3, [9])];

    sv.server.time = 1;
    sv.server.clientEntityFields = {};
    sv.server.edicts = edicts;
    sv.server.num_edicts = edicts.length;
    // Only the fat PVS lookup of the world model is called.
    sv.server.worldmodel = {
      getFatPvsByPoint: () => ({ areRevealed: (leafs: number[]) => leafs.some((leaf) => revealed.includes(leaf)) }),
    } as unknown as BrushModel;
    // The fake client has only the entity states; no player is spawned, so writePlayersToClient sends nothing.
    sv.svs.clients = [client] as unknown as ServerClient[];

    return {
      messages: sv.messages,
      clientEdict: edicts[1],
      client,
      edicts,
      warnings,
      reveal: (leafs: number[]) => {
        revealed = leafs;
      },
      setEdictCount: (count: number) => {
        sv.server.num_edicts = count;
      },
    };
  }

  /**
   * Moves every entity 10 units along x. Each one's update is then the edict number (2 bytes), the bits (4) and one
   * coordinate (4): 10 bytes.
   * @param context The test's context.
   */
  function moveAll(context: Context): void {
    for (const edict of context.edicts.slice(1)) {
      edict.entity!.origin[0] += 10;
    }
  }

  /**
   * The datagram of one frame after {@link moveAll} with room for the updates of the first two entities only: the
   * message byte, two 10-byte updates and the terminating short.
   * @returns The datagram.
   */
  function datagramForTwoMoves(): SzBuffer {
    return new SzBuffer(1 + 10 + 10 + 2, 'writeEntitiesToClient, room for two moves');
  }

  /**
   * Asserts that a datagram ends its entities with the terminating short.
   * @param msg The datagram.
   */
  function assertTerminated(msg: SzBuffer): void {
    assert.equal(new DataView(msg.data).getUint16(msg.cursize - 2, true), 0);
  }

void test('sends an entity in the PVS as it is and one outside it as free', () => {
    const { messages, clientEdict, client, reveal } = createContext();

    reveal([5]);
    messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'writeEntitiesToClient'), 0);

    assert.equal(client.getEntityState(2).free, false);
    assertNear(client.getEntityState(2).origin[0], 2);
    assert.equal(client.getEntityState(3).free, true);
  });

  void test('frees an entity that left the PVS since the frame before, and keeps the one still in it', () => {
    const { messages, clientEdict, client, reveal } = createContext();

    reveal([5, 9]);
    messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'writeEntitiesToClient frame 1'), 0);
    assert.equal(client.getEntityState(3).free, false);

    reveal([5]);
    messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'writeEntitiesToClient frame 2'), 0);

    assert.equal(client.getEntityState(2).free, false);
    assert.equal(client.getEntityState(3).free, true, 'what was written the frame before does not count for this one');
  });

  // Before, the entities a full datagram did not reach were sent as free, and the free pass wrote with no room check
  // into the full buffer, which threw.
  void test('an entity whose update does not fit stays on the client as it was, and goes in the next datagram', () => {
    const context = createContext();
    const { messages, clientEdict, client, reveal } = context;

    reveal([5, 9]);
    messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);
    moveAll(context);

    const full = datagramForTwoMoves();

    messages.writeEntitiesToClient(clientEdict, full, 0);

    assertNear(client.getEntityState(2).origin[0], 12);
    assert.equal(client.getEntityState(3).free, false);
    // The update that did not fit is not taken as sent.
    assertNear(client.getEntityState(3).origin[0], 3);
    assertTerminated(full);

    messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 3'), 0);

    assertNear(client.getEntityState(3).origin[0], 13);
  });

  void test('an entity that left the view while the datagram is full is freed in a later one', () => {
    const context = createContext();
    const { messages, clientEdict, client, edicts, reveal } = context;

    reveal([5, 9]);
    messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);

    // The client's own move (10 bytes) and one removal: number, bits, then the classname cleared (1), free (1) and the
    // model (1), 9 bytes.
    reveal([]);
    edicts[1].entity!.origin[0] += 10;
    messages.writeEntitiesToClient(clientEdict, new SzBuffer(1 + 10 + 9 + 2, 'frame 2'), 0);

    assert.equal(client.getEntityState(2).free, true);
    assert.equal(client.getEntityState(3).free, false, 'the removal that did not fit waits');

    messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 3'), 0);

    assert.equal(client.getEntityState(3).free, true);
  });

  void test('a new entity whose update is larger than the room left waits instead of overflowing the datagram', () => {
    const { messages, clientEdict, client, reveal } = createContext();
    // Room for 29 bytes of entities, more than the old 16-byte check asked for, less than a whole new entity: its
    // classname alone and the three coordinates of its origin are 17 bytes after the 6 of number and bits.
    const msg = new SzBuffer(32, 'writeEntitiesToClient, too small for a new entity');

    reveal([5, 9]);

    assert.doesNotThrow(() => messages.writeEntitiesToClient(clientEdict, msg, 0));
    assert.equal(client.getEntityState(1).classname, null, 'nothing of the client\'s own entity was taken as sent');
    assert.equal(msg.cursize, 3, 'the message byte and the terminator');
    assertTerminated(msg);
  });

  void test('leaves the reserved bytes free for what is written after the entities', () => {
    const context = createContext();
    const { messages, clientEdict, client, reveal } = context;
    const msg = new SzBuffer(4096, 'writeEntitiesToClient with a reserve');
    const reserved = 4096 - datagramForTwoMoves().maxsize;

    reveal([5, 9]);
    messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);
    moveAll(context);
    messages.writeEntitiesToClient(clientEdict, msg, reserved);

    assert.ok(msg.cursize <= 4096 - reserved, `${msg.cursize} bytes written`);
    assertNear(client.getEntityState(3).origin[0], 3);
  });

  void test('warns once when updates start to wait, and again only after a datagram where all fit', () => {
    const context = createContext();
    const { messages, clientEdict, warnings, reveal } = context;

    reveal([5, 9]);
    messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);

    for (const fits of [false, false, true, false]) {
      moveAll(context);
      messages.writeEntitiesToClient(clientEdict, fits ? new SzBuffer(4096, 'room') : datagramForTwoMoves(), 0);
    }

    assert.equal(warnings.length, 2);
  });

  void describe('priority', () => {
    /** The client's own update goes first; these leave room for it and one other 10-byte update. */
    void test('a near entity goes before a far one', () => {
      const context = createContext();
      const { messages, clientEdict, client, edicts, reveal } = context;

      placeAt(edicts[2], 3000);
      placeAt(edicts[3], 100);
      reveal([5, 9]);
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);
      moveAll(context);
      messages.writeEntitiesToClient(clientEdict, datagramForTwoMoves(), 0);

      assertNear(client.getEntityState(3).origin[0], 13);
      assertNear(client.getEntityState(2).origin[0], 2);
    });

    void test('a far entity whose update keeps waiting gets through ahead of a near one, so none waits forever', () => {
      const context = createContext();
      const { messages, clientEdict, client, edicts, reveal } = context;
      let framesWaited = 0;

      placeAt(edicts[2], 3000);
      placeAt(edicts[3], 100);
      reveal([5, 9]);
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);

      // Both move every frame, and only one of them fits each time.
      while (client.getEntityState(2).origin[0] === 2 && framesWaited < ServerMessages.ENTITY_PRIORITY_LEVELS) {
        moveAll(context);
        messages.writeEntitiesToClient(clientEdict, datagramForTwoMoves(), 0);
        framesWaited++;
      }

      assert.notEqual(client.getEntityState(2).origin[0], 2, `still waiting after ${framesWaited} datagrams`);
      assert.ok(framesWaited > 1, 'the near one went first at the start');
    });

    void test('the removal of an entity the client shows goes before an update', () => {
      const context = createContext();
      const { messages, clientEdict, client, edicts, reveal } = context;

      placeAt(edicts[3], 100);
      reveal([5, 9]);
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);

      // Edict 2 leaves the view, the client and edict 3 move. After the client's move there is room for edict 3's
      // move (10 bytes) or the removal (9), not both.
      reveal([9]);
      moveAll(context);
      messages.writeEntitiesToClient(clientEdict, datagramForTwoMoves(), 0);

      assert.equal(client.getEntityState(2).free, true);
      assertNear(client.getEntityState(3).origin[0], 3);
    });

    void test('a muzzle flash, shown for one frame only, goes before a nearer entity\'s move', () => {
      const { messages, clientEdict, client, edicts, reveal } = createContext();

      placeAt(edicts[2], 100);
      placeAt(edicts[3], 3000);
      reveal([5, 9]);
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);

      // The flash is number, bits, effects and alpha (8 bytes), the move 10: room for one of them.
      edicts[2].entity!.origin[0] += 10;
      edicts[3].entity!.effects = Defs.effect.EF_MUZZLEFLASH;
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(1 + 10 + 2, 'frame 2'), 0);

      assert.equal(client.getEntityState(3).effects, Defs.effect.EF_MUZZLEFLASH);
      assertNear(client.getEntityState(2).origin[0], 2);
    });

    void test('telling the client an edict it never had is free waits behind every update', () => {
      const context = createContext();
      const { messages, clientEdict, client, edicts, reveal } = context;

      reveal([5, 9]);
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);

      // A new edict out of view, never sent: its free is 7 bytes (number, bits, the free byte).
      edicts.push(createEdict(4, [12]));
      context.setEdictCount(edicts.length);
      moveAll(context);
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(1 + 10 + 10 + 10 + 2, 'frame 2'), 0);

      assertNear(client.getEntityState(3).origin[0], 13);
      assert.equal(client.getEntityState(4).free, false, 'still waiting');
    });
  });

  void describe('what a lost datagram carried', () => {
    /**
     * Loses a datagram that carried an update of one entity.
     * @param client The client it was sent to.
     * @param edictNumber The entity.
     * @param bits What the update carried.
     */
    function lose(client: FakeClient, edictNumber: number, bits: number): void {
      const contents = new DatagramContents();
      const fields: EntityDeltaFields = { bits, sequenceFields: 0, gameFields: 0, clear() {} };

      contents.addEntity(edictNumber, fields);
      client.resends.datagramLost(contents);
    }

    void test('waits for a datagram with room, and is sent once', () => {
      const { messages, clientEdict, client, reveal } = createContext();

      reveal([5, 9]);
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);
      lose(client, 3, Protocol.u.origin1);

      const full = new SzBuffer(1 + 9 + 2, 'frame 2, one byte short');
      messages.writeEntitiesToClient(clientEdict, full, 0);
      assert.equal(full.cursize, 1 + 2);

      const contents = new DatagramContents();
      const roomy = new SzBuffer(4096, 'frame 3');
      messages.writeEntitiesToClient(clientEdict, roomy, 0, contents);
      assert.equal(roomy.cursize, 1 + 10 + 2);

      // It is noted again, for the case that this datagram is lost as well.
      const noted: number[][] = [];
      contents.forEachEntity((...entry) => { noted.push(entry); });
      assert.deepEqual(noted, [[3, Protocol.u.origin1, 0, 0]]);

      const idle = new SzBuffer(4096, 'frame 4');
      messages.writeEntitiesToClient(clientEdict, idle, 0);
      assert.equal(idle.cursize, 1 + 2);
    });

    void test('is dropped when the entity is gone by now and the client knows', () => {
      const { messages, clientEdict, client, reveal } = createContext();

      reveal([5, 9]);
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 1'), 0);
      reveal([5]);
      messages.writeEntitiesToClient(clientEdict, new SzBuffer(4096, 'frame 2'), 0);
      lose(client, 3, Protocol.u.origin1);

      // An origin for a free edict would bring it back on the client, without a class or a model.
      const msg = new SzBuffer(4096, 'frame 3');
      messages.writeEntitiesToClient(clientEdict, msg, 0);
      assert.equal(msg.cursize, 1 + 2);
    });
  });
});
