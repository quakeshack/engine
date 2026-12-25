import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { ConsoleCommand } from '../../source/engine/common/Cmd.ts';
import type { SzBuffer } from '../../source/engine/network/MSG.ts';
import * as Protocol from '../../source/engine/network/Protocol.ts';
import type { ServerDependencies } from '../../source/engine/server/ServerDependencies.ts';
import { ServerEdict } from '../../source/engine/server/Edict.ts';
import { ServerClient } from '../../source/engine/server/Client.ts';
import { eventBus } from '../../source/engine/common/EventBus.ts';
import Cmd from '../../source/engine/common/Cmd.ts';
import COM from '../../source/engine/common/Com.ts';

import { createTestServer, createTestServerHost, defaultMockEngine, withMockEngine } from '../support/fixtures.ts';
import { createCvarStub } from '../support/cvarStub.ts';
import type Server from '../../source/engine/server/Server.ts';
import type ServerHost from '../../source/engine/server/ServerHost.ts';
import type { ServerEngineAPI } from '../../source/engine/server/ServerEngineAPI.ts';
import type { GameTrace } from '../../source/engine/common/GameApiSupport.ts';
import Vector from '../../source/shared/Vector.ts';
import { content } from '../../source/shared/Defs.ts';
import { EventDelivery } from '../../source/shared/EventDelivery.ts';
import { assertNear } from '../support/assertions.ts';

// The commands and the clients of these tests are stand-ins with the members the host reads.
const asCommand = (context: object): ConsoleCommand => context as unknown as ConsoleCommand;
const asClient = (client: object): ServerClient => client as unknown as ServerClient;
const asBuffer = (buffer: object): SzBuffer => buffer as unknown as SzBuffer;

/**
 * Builds a server host over a server whose frame parts record the order in which a frame calls them.
 * @param options server shape
 * @returns the host, its server and the recorded calls
 */
function createFrameHost({ paused = false, maxclients = 1, calls = [], active = true, profiling = false }: { paused?: boolean; maxclients?: number; calls?: string[]; active?: boolean; profiling?: boolean } = {}): { serverHost: ServerHost, sv: Server, calls: string[] } {
  const datagram = (name: string) => asBuffer({ clear() { calls.push(`${name}.clear`); } });
  const sv = createTestServer();

  // The frame hands the time step to the game and clears the two datagrams.
  sv.server.gameAPI = { frametime: 0 } as Server['server']['gameAPI'];
  sv.server.datagram = datagram('datagram');
  sv.server.expedited_datagram = datagram('expedited_datagram');
  sv.server.paused = paused;
  sv.server.active = active;
  sv.svs.maxclients = maxclients;
  sv.CheckForNewClients = () => { calls.push('CheckForNewClients'); };
  sv.RunClients = () => { calls.push('RunClients'); };
  sv.RunScheduledGameCommands = () => { calls.push('RunScheduledGameCommands'); };
  sv.physics.physics = () => { calls.push('physics'); };
  sv.messages.sendClientMessages = () => { calls.push('sendClientMessages'); };

  return { ...createTestServerHost({ server: sv, host: { profiling: () => profiling } }), calls };
}

void describe('ServerHost', () => {
  void describe('ServerFrame', () => {
    void test('hands the time step to the server and the game instead of reading a global', () => {
      const { serverHost, sv } = createFrameHost();

      serverHost.ServerFrame(0.05, 123.5);

      assert.equal(sv.server.frametime, 0.05);
      assert.equal(sv.server.gameAPI!.frametime, 0.05);
      assert.equal(sv.svs.realtime, 123.5);
    });

    void test('runs the parts of a frame in order', () => {
      const { serverHost, calls } = createFrameHost({ maxclients: 4 });

      serverHost.ServerFrame(0.1, 0);

      assert.deepEqual(calls, [
        'datagram.clear',
        'expedited_datagram.clear',
        'CheckForNewClients',
        'RunClients',
        'physics',
        'RunScheduledGameCommands',
        'sendClientMessages',
      ]);
    });

    void test('simulates a multiplayer server regardless of the simulation gate', () => {
      const { serverHost, calls } = createFrameHost({ maxclients: 2 });

      serverHost.simulationAllowed = false;
      serverHost.ServerFrame(0.1, 0);

      assert.ok(calls.includes('physics'));
    });

    void test('holds the world of a single player server while the gate is closed', () => {
      const { serverHost, calls } = createFrameHost({ maxclients: 1 });

      serverHost.simulationAllowed = false;
      serverHost.ServerFrame(0.1, 0);

      assert.ok(!calls.includes('physics'));
      assert.ok(calls.includes('sendClientMessages'), 'clients are still served');
    });

    void test('simulates a single player server once the gate is open', () => {
      const { serverHost, calls } = createFrameHost({ maxclients: 1 });

      serverHost.simulationAllowed = true;
      serverHost.ServerFrame(0.1, 0);

      assert.ok(calls.includes('physics'));
    });

    void test('never simulates a paused server', () => {
      const { serverHost, calls } = createFrameHost({ maxclients: 4, paused: true });

      serverHost.ServerFrame(0.1, 0);

      assert.ok(!calls.includes('physics'));
    });

    void test('keeps the gate of one server host apart from the gate of another', () => {
      const first = createFrameHost({ maxclients: 1 });
      const second = createFrameHost({ maxclients: 1 });

      first.serverHost.simulationAllowed = true;
      first.serverHost.ServerFrame(0.1, 0);
      second.serverHost.ServerFrame(0.1, 0);

      assert.ok(first.calls.includes('physics'));
      assert.ok(!second.calls.includes('physics'));
    });
  });

  void describe('Frame', () => {
    void test('does nothing while no server is active', () => {
      const { serverHost, calls } = createFrameHost({ active: false });

      serverHost.Frame(0.1, 0);

      assert.deepEqual(calls, []);
    });

    void test('runs a server frame while a server is active', () => {
      const { serverHost, calls } = createFrameHost();

      serverHost.Frame(0.1, 0);

      assert.ok(calls.includes('sendClientMessages'));
    });

    void test('profiles the frame when host_speeds asks for it', () => {
      const { serverHost } = createFrameHost({ profiling: true });
      const profile = console.profile;
      const profileEnd = console.profileEnd;
      const recorded: Array<[string, string | undefined]> = [];

      console.profile = (label?: string) => { recorded.push(['start', label]); };
      console.profileEnd = (label?: string) => { recorded.push(['end', label]); };

      try {
        serverHost.Frame(0.1, 0);
      } finally {
        console.profile = profile;
        console.profileEnd = profileEnd;
      }

      assert.deepEqual(recorded, [['start', 'ServerHost.ServerFrame'], ['end', 'ServerHost.ServerFrame']]);
    });
  });

  void describe('ShutdownServer', () => {
    void test('is already inactive when it announces the shutdown, so a listener cannot shut it down twice', () => {
      const sv = createTestServer({ sys: { Print() {}, FloatTime: () => 0 } });
      const { serverHost } = createTestServerHost({ server: sv });
      let activeWhenAnnounced = null;

      sv.server.active = true;
      sv.ShutdownServer = () => {};

      const unsubscribe = eventBus.subscribe('server.shutting-down', () => {
        activeWhenAnnounced = sv.server.active;
      });

      try {
        serverHost.ShutdownServer();
      } finally {
        unsubscribe();
      }

      assert.equal(activeWhenAnnounced, false);
    });
  });

  void describe('AnnounceChangelevel', () => {
    void test('holds the server frame and tells every connected client, but nobody else', () => {
      const writes: Array<[string, number, unknown]> = [];
      const makeClient = (state: number) => asClient({
        state,
        message: {
          writeByte(value: number) { writes.push(['byte', state, value]); },
          writeString(value: string) { writes.push(['string', state, value]); },
        },
      });
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });

      sv.svs.maxclients = 3;
      sv.svs.clients = [makeClient(ServerClient.STATE.SPAWNED), makeClient(ServerClient.STATE.FREE), makeClient(ServerClient.STATE.CONNECTED)];

      serverHost.AnnounceChangelevel('e1m2');

      assert.equal(sv.svs.changelevelIssued, true);
      assert.deepEqual(writes.filter(([kind]) => kind === 'string'), [
        ['string', ServerClient.STATE.SPAWNED, 'e1m2'],
        ['string', ServerClient.STATE.CONNECTED, 'e1m2'],
      ]);
    });
  });

  void describe('StartMap', () => {
    void test('resets the carried-over server flags and reports a successful spawn', async () => {
      const spawned: string[] = [];
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });

      sv.svs.serverflags = 7;
      sv.SpawnServer = (mapname: string) => { spawned.push(mapname); return Promise.resolve(true); };
      sv.ShutdownServer = () => { assert.fail('must not shut down a server that spawned'); };

      assert.equal(await serverHost.StartMap('start'), true);
      assert.deepEqual(spawned, ['start']);
      assert.equal(sv.svs.serverflags, 0);
    });

    void test('shuts the server down again when the map cannot be spawned', async () => {
      let shutdowns = 0;
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });

      sv.SpawnServer = () => Promise.resolve(false);
      sv.ShutdownServer = () => { shutdowns++; };

      assert.equal(await serverHost.StartMap('nowhere'), false);
      assert.equal(shutdowns, 1);
    });
  });

  void describe('Changelevel', () => {
    void test('keeps the players spawn parameters and does not reset the server flags', async () => {
      const calls: string[] = [];
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });

      sv.svs.serverflags = 3;
      sv.SaveSpawnparms = () => { calls.push('SaveSpawnparms'); };
      sv.SpawnServer = (mapname: string) => { calls.push(`SpawnServer ${mapname}`); return Promise.resolve(true); };
      sv.ShutdownServer = () => { assert.fail('must not shut down a server that spawned'); };

      assert.equal(await serverHost.Changelevel('e1m2'), true);
      assert.deepEqual(calls, ['SaveSpawnparms', 'SpawnServer e1m2']);
      assert.equal(sv.svs.serverflags, 3);
    });
  });

  void describe('maxplayers', () => {
    void test('reports the current value without an argument', () => {
      const printed: string[] = [];
      const sv = createTestServer({ con: { Print(text: string) { printed.push(text); }, DPrint() {}, PrintWarning() {}, PrintError() {}, PrintSuccess() {}, StartCapturing() {}, StopCapturing: () => '' } });
      const { serverHost } = createTestServerHost({ server: sv });

      sv.svs.maxclients = 4;
      serverHost.maxplayers();

      assert.deepEqual(printed, ['"maxplayers" is "4"\n']);
    });

    void test('cannot be changed while a server is running', () => {
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });

      sv.svs.maxclients = 2;
      sv.server.active = true;
      serverHost.maxplayers('8');

      assert.equal(sv.svs.maxclients, 2);
    });

    void test('is at least one and at most the limit', () => {
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });

      sv.svs.maxclientslimit = 16;

      serverHost.maxplayers('0');
      assert.equal(sv.svs.maxclients, 1);

      serverHost.maxplayers('99');
      assert.equal(sv.svs.maxclients, 16);
    });
  });

  void describe('console commands that name a client', () => {
    void test('name gives a renamed client a unique name and tells the others', () => {
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });
      const taken = { state: ServerClient.STATE.CONNECTED, name: 'Ranger' };
      const client = { num: 2, name: 'unconnected' };
      const written: unknown[] = [];

      sv.svs.maxclients = 1;
      sv.svs.clients = [asClient(taken)];
      sv.server.reliable_datagram = asBuffer({
        writeByte(value: number) { written.push(value); },
        writeString(value: string) { written.push(value); },
      });

      serverHost.name(asCommand({ client }), 'Ranger');

      assert.equal(client.name, 'Ranger2');
      assert.deepEqual(written.slice(1), [2, 'Ranger2']);
    });

    void test('name ignores the local console, which has no client to rename', () => {
      const { serverHost, sv } = createFrameHost();

      assert.doesNotThrow(() => { serverHost.name(asCommand({ client: null }), 'Ranger'); });
      assert.equal(sv.svs.clients.length, 0);
    });

    void test('kick names the local operator as the one who kicked', () => {
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });
      const dropped: unknown[][] = [];
      const target = { state: ServerClient.STATE.SPAWNED, name: 'Victim' };

      serverHost.getLocalOperatorName = () => 'Operator';
      sv.svs.maxclients = 1;
      sv.svs.clients = [asClient(target)];
      sv.dropClient = (client: ServerClient, crash: boolean, reason: string) => { dropped.push([client, crash, reason]); };
      sv.server.active = true;

      serverHost.kick(asCommand({ client: null, argv: ['kick', 'victim'], args: null, forward: () => false }));

      assert.deepEqual(dropped, [[target, false, 'Kicked by Operator']]);
    });
  });

  void describe('give', () => {
    /**
     * Runs `give` for a player on a server with cheats on, whose game answers `canGive` as given.
     * @returns What the player was told and how many spawns were scheduled.
     */
    function give(classname: string, canGive: ((classname: string) => boolean) | null): { prints: string[], scheduled: number } {
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });
      const prints: string[] = [];
      let scheduled = 0;

      sv.cheats = createCvarStub(1);
      // the game of this test has nothing but the hook
      sv.server.gameAPI = (canGive !== null ? { canGive } : {}) as Server['server']['gameAPI'];
      sv.clientPrint = (_client: ServerClient, message: string) => { prints.push(message); };
      sv.ScheduleGameCommand = () => { scheduled++; };

      serverHost.give(asCommand({ client: { edict: null }, forward: () => false }), classname);

      return { prints, scheduled };
    }

    void test('spawns what the game allows', () => {
      assert.deepEqual(give('item_shells', (classname: string) => classname === 'item_shells'), { prints: [], scheduled: 1 });
    });

    void test('refuses what the game does not allow', () => {
      assert.deepEqual(give('monster_army', (classname: string) => classname === 'item_shells'), { prints: ['Cannot give monster_army\n'], scheduled: 0 });
    });

    void test('gives nothing in a game without the hook', () => {
      assert.deepEqual(give('item_shells', null), { prints: ['Cannot give item_shells\n'], scheduled: 0 });
    });
  });

  void describe('ent_create', () => {
    /** An entity the cheat placed: where, and where it looks. */
    interface Placed { readonly origin: Vector; readonly yaw: number }

    /** The world of a test: whether an entity with the box fits at a spot, whether the player sees the spot. */
    interface ScriptedWorld {
      readonly fits: (spot: Vector, maxs: Vector | null) => boolean;
      readonly visible: (spot: Vector) => boolean;
    }

    const OPEN_WORLD: ScriptedWorld = { fits: () => true, visible: () => true };

    /**
     * Runs `ent_create` for a player who stands at the origin and looks along +x, on a server whose game answers
     * `canSpawn` for `monster_*` and whose world the test scripts; the placing runs at once instead of in the next frame.
     * @returns What the player was told and what was placed.
     */
    function entCreate(argv: string[], { cheats = 1, world = OPEN_WORLD, spawns = true }: { cheats?: number, world?: ScriptedWorld, spawns?: boolean } = {}): { prints: string[], placed: Placed[] } {
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });
      const prints: string[] = [];
      const placed: Placed[] = [];
      const player = { entity: { origin: new Vector(0.0, 0.0, 0.0), v_angle: new Vector(0.0, 0.0, 0.0) } };

      sv.cheats = createCvarStub(cheats);
      // the game of this test has nothing but the hook
      sv.server.gameAPI = { canSpawn: (classname: string) => classname.startsWith('monster_') } as Server['server']['gameAPI'];
      sv.clientPrint = (_client: ServerClient, message: string) => { prints.push(message); };
      sv.ScheduleGameCommand = (callback) => { callback(); };
      sv.engineAPI.DetermineStaticWorldContents = () => content.CONTENT_EMPTY;
      sv.engineAPI.Traceline = (start, end, _noMonsters, _passEdict, _mins = null, maxs = null) => {
        const fits = start.equals(end) ? world.fits(end, maxs) : world.visible(end);
        return { solid: { all: false, start: !fits }, fraction: fits ? 1.0 : 0.5 } as GameTrace;
      };
      sv.engineAPI.SpawnEntity = ((_classname: string, initialData: { origin: Vector, angles: Vector }) => {
        if (!spawns) {
          return null;
        }

        placed.push({ origin: initialData.origin, yaw: initialData.angles[1] });
        return {};
      }) as unknown as ServerEngineAPI['SpawnEntity']; // records the data, the cheat only checks for null

      serverHost.entCreate(asCommand({ client: { edict: player }, forward: () => false }), ...argv);

      return { prints, placed };
    }

    void test('places as many as asked for, the first in front of the player, each facing the player', () => {
      const { prints, placed } = entCreate(['monster_army', '10']);

      assert.deepEqual(prints, ['Created 10 monster_army\n']);
      assert.equal(placed.length, 10);
      assert.deepEqual([...placed[0].origin], [128.0, 0.0, 0.0]);

      for (const { origin, yaw } of placed) {
        assertNear(yaw, new Vector(0.0, 0.0, 0.0).subtract(origin).toAngles()[1], 1e-4);
      }

      assert.equal(new Set(placed.map(({ origin }) => origin.toString())).size, 10, 'two on one spot');
    });

    void test('keeps the box of a large monster out of a wall', () => {
      // A wall at x = 300, which the player sees up to; a box reaching into it does not fit.
      const world: ScriptedWorld = {
        fits: (spot, maxs) => spot[0] + (maxs?.[0] ?? 0.0) < 300.0,
        visible: (spot) => spot[0] < 300.0,
      };

      const { placed } = entCreate(['monster_army', '40'], { world });

      assert.equal(placed.length, 40);
      assert.ok(placed.every(({ origin }) => origin[0] + 32.0 < 300.0), 'placed into the wall');
    });

    void test('skips the spots the player cannot see', () => {
      const { placed } = entCreate(['monster_army', '20'], { world: { fits: () => true, visible: (spot) => spot[1] >= 0.0 } });

      assert.equal(placed.length, 20);
      assert.ok(placed.every(({ origin }) => origin[1] >= 0.0), 'placed behind a wall');
    });

    void test('says how many found no room', () => {
      // Free only near the center (128, 0): the center and its 4 neighbors 72 units off, not the diagonals 102 units off.
      const world: ScriptedWorld = { fits: (spot) => Math.hypot(spot[0] - 128.0, spot[1]) < 80.0, visible: () => true };

      assert.deepEqual(entCreate(['monster_army', '8'], { world }).prints, ['Created 5 monster_army, no room for 3\n']);
    });

    void test('places one without a count', () => {
      assert.equal(entCreate(['monster_army']).placed.length, 1);
    });

    void test('refuses what the game does not allow', () => {
      assert.deepEqual(entCreate(['item_shells', '5']), { prints: ['Cannot create item_shells\n'], placed: [] });
    });

    void test('refuses without cheats', () => {
      assert.deepEqual(entCreate(['monster_army', '5'], { cheats: 0 }), { prints: ['Cheats are not enabled on this server.\n'], placed: [] });
    });

    void test('says so when the game cannot create the class', () => {
      assert.deepEqual(entCreate(['monster_nonexistent', '5'], { spawns: false }).prints, ['Cannot create monster_nonexistent\n']);
    });
  });

  void describe('say_team', () => {
    type Player = 'red' | 'blue' | 'me';

    /**
     * The sender `me` says something to their team on a server with three connected players. The game, when it has the
     * hooks, calls two players teammates when its teams are on and they share a team other than 0, which is id1's rule.
     * @param teams Each player's team, or `null` for a game without the hooks.
     * @param teamsInUse Whether the game is played in teams (id1: `teamplay` on).
     * @returns The players that got the message.
     */
    function sayTeam(teams: Record<Player, number> | null, teamsInUse = true): Player[] {
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });
      const players: Player[] = ['red', 'blue', 'me'];
      const clients = players.map((name) => asClient({ name, state: ServerClient.STATE.SPAWNED, edict: { name } }));
      const teamOf = new Map(clients.map((client, index) => [client.edict, teams?.[players[index]] ?? 0]));
      const recipients: Player[] = [];

      sv.svs.maxclients = clients.length;
      sv.svs.clients = clients;
      // the game of this test has nothing but the hooks
      sv.server.gameAPI = (teams !== null ? {
        usesTeams: () => teamsInUse,
        areTeammates: (first: ServerEdict, second: ServerEdict) => teamsInUse && teamOf.get(first)! > 0 && teamOf.get(first) === teamOf.get(second),
      } : {}) as Server['server']['gameAPI'];
      sv.sendChatMessageToClient = (client: ServerClient) => { recipients.push(client.name as Player); };

      serverHost.sayTeam(asCommand({ client: clients[2], forward: () => false }), 'regroup');

      return recipients;
    }

    // The engine read its own `teamplay` and `team` until the game took over the rule (G1 design item 11).
    void test('reaches the sender and the teammates the game names', () => {
      assert.deepEqual(sayTeam({ red: 1, blue: 2, me: 1 }), ['red', 'me']);
    });

    void test('reaches the sender even when the game gives them no team', () => {
      assert.deepEqual(sayTeam({ red: 0, blue: 0, me: 0 }), ['me']);
    });

    // With its teams off the game calls nobody a teammate (`aim` needs that answer), which kept team chat to the sender.
    void test('reaches everybody while the game is not played in teams', () => {
      assert.deepEqual(sayTeam({ red: 1, blue: 2, me: 1 }, false), ['red', 'blue', 'me']);
      assert.deepEqual(sayTeam({ red: 0, blue: 0, me: 0 }, false), ['red', 'blue', 'me']);
    });

    void test('reaches everybody in a game without the hooks', () => {
      assert.deepEqual(sayTeam(null), ['red', 'blue', 'me']);
    });
  });

  void describe('the console of the server', () => {
    /**
     * A player says something to their team.
     * @param dedicated Whether the server is a dedicated one, or a listen server whose console is its host's.
     * @returns What the server printed to its console.
     */
    function consoleAfterChat(dedicated: boolean): string[] {
      const printed: string[] = [];
      const sv = createTestServer({ con: { Print: (text: string) => { printed.push(text); }, DPrint() {}, PrintWarning() {}, PrintError() {}, PrintSuccess() {}, StartCapturing() {}, StopCapturing: () => '' } });
      const { serverHost } = createTestServerHost({ server: sv, host: { dedicated } });
      const sender = asClient({ name: 'red', state: ServerClient.STATE.SPAWNED, edict: {} });

      sv.svs.maxclients = 1;
      sv.svs.clients = [sender];
      sv.server.gameAPI = {} as Server['server']['gameAPI'];
      sv.sendChatMessageToClient = () => {};
      serverHost.sayTeam(asCommand({ client: sender, forward: () => false }), 'regroup');

      return printed;
    }

    // It is the console of the player who hosts: they read the other team's chat there, and their own lines twice.
    void test('shows no chat on a listen server', () => {
      assert.deepEqual(consoleAfterChat(false), []);
    });

    void test('shows the chat on a dedicated server', () => {
      assert.deepEqual(consoleAfterChat(true), ['red: regroup\n']);
    });
  });

  void describe('InitIdentityCommands', () => {
    void test('registers name and color for a server that has no client sharing its command table', () => {
      const { serverHost } = createFrameHost();

      Cmd.Init();
      serverHost.InitIdentityCommands();

      const names = Cmd.GetCommandNames();

      assert.ok(names.includes('name'));
      assert.ok(names.includes('color'));
    });
  });

  void describe('InitSessionRequestCommands', () => {
    /**
     * Registers the commands over a running server and collects what they hand over.
     * @param [options] server state
     * @returns the collected requests and a way to run a line
     */
    function createSessionCommands({ active = true, changelevelIssued = false }: { active?: boolean; changelevelIssued?: boolean } = {}): { requests: object[], run: (text: string, client?: ServerClient | null) => Promise<void>, sv: Server } {
      const { serverHost, sv } = createFrameHost({ active });
      const requests: object[] = [];

      sv.svs.changelevelIssued = changelevelIssued;
      Cmd.Init();
      serverHost.InitSessionRequestCommands((request) => requests.push(request));

      return { requests, sv, run: async (text: string, client: ServerClient | null = null) => {
          // The command parser reads the text through the registry's `COM`.
          await withMockEngine({ ...defaultMockEngine({}, null), COM }, async () => { await Cmd.ExecuteString(text, client); });
        },
      };
    }

    void test('hands a level change over instead of acting on the server', async () => {
      const { requests, run } = createSessionCommands();

      await run('changelevel e1m2');

      assert.deepEqual(requests, [{ kind: 'changelevel', mapname: 'e1m2' }]);
    });

    void test('hands a restart over', async () => {
      const { requests, run } = createSessionCommands();

      await run('restart');

      assert.deepEqual(requests, [{ kind: 'restart' }]);
    });

    void test('ignores both without a running server', async () => {
      const { requests, run } = createSessionCommands({ active: false });

      await run('changelevel e1m2');
      await run('restart');

      assert.deepEqual(requests, []);
    });

    void test('asks for one level change only, once it was announced', async () => {
      const { requests, run } = createSessionCommands({ changelevelIssued: true });

      await run('changelevel e1m2');

      assert.deepEqual(requests, []);
    });

    void test('does not let a remote player change the level or restart', async () => {
      const { requests, run } = createSessionCommands();
      const remote = asClient({ edict: null, name: 'guest' });

      await run('changelevel e1m2', remote);
      await run('restart', remote);

      assert.deepEqual(requests, []);
    });
  });

  void describe('viewthing', () => {
    /**
     * @param entities entities on the map, null for a free edict
     * @returns a host over a map with these entities
     */
    function createMapHost(entities: Array<object | null>): { serverHost: ServerHost, edicts: Array<{ entity: { frame?: number } | null }> } {
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });
      const edicts = entities.map((entity) => ({ entity, isFree: () => entity === null })) as Array<{ entity: { frame?: number } | null; isFree: () => boolean }>;

      sv.server.active = true;
      // The viewthing lookup reads the entity of each edict and whether the edict is free.
      sv.server.edicts = edicts as unknown as ServerEdict[];
      sv.server.num_edicts = edicts.length;

      return { serverHost, edicts };
    }

    void test('is the first viewthing on the map, with its model and frame', () => {
      const { serverHost } = createMapHost([{ classname: 'worldspawn' }, null, { classname: 'viewthing', modelindex: 7, frame: 3 }]);

      assert.deepEqual(serverHost.getViewthing(), { modelindex: 7, frame: 3 });
    });

    void test('is nothing on a map without one', () => {
      const { serverHost } = createMapHost([{ classname: 'worldspawn' }]);

      assert.equal(serverHost.getViewthing(), null);
    });

    void test('is nothing while no server runs', () => {
      const { serverHost } = createMapHost([{ classname: 'viewthing', modelindex: 1, frame: 0 }]);

      serverHost.sv.server.active = false;

      assert.equal(serverHost.getViewthing(), null);
    });

    void test('shows the frame it is told to', () => {
      const { serverHost, edicts } = createMapHost([{ classname: 'viewthing', modelindex: 1, frame: 0 }]);

      serverHost.setViewthingFrame(5);

      assert.equal(edicts[0].entity!.frame, 5);
    });

    void test('setting a frame without a viewthing does nothing', () => {
      const { serverHost } = createMapHost([{ classname: 'worldspawn' }]);

      assert.doesNotThrow(() => { serverHost.setViewthingFrame(5); });
    });
  });

  void describe('spawn', () => {
    /** The opcode of the event that carries a value the client keeps. */
    const VALUE_EVENT = 4;

    /**
     * A server whose game tells a joining player one value, and a client that has been sent the server data.
     * @returns The host, its server and the client.
     */
    function createJoiningClient(): { serverHost: ServerHost; sv: Server; client: ServerClient } {
      const sv = createTestServer();
      const { serverHost } = createTestServerHost({ server: sv });
      const client = new ServerClient(0, sv);

      client.state = ServerClient.STATE.CONNECTED;
      sv.svs.maxclients = 1;
      sv.svs.clients = [client];
      sv.server.edicts = [new ServerEdict(0, sv), new ServerEdict(1, sv)];
      sv.messages.writeClientdataToMessage = () => true;

      // `spawn` reads the name and the angles of the player, and calls these four.
      const player = { netname: 'Ranger', angles: new Vector(), restoreSpawnParameters() {} };

      client.edict.entity = player as unknown as ServerEdict['entity'];
      sv.server.gameAPI = {
        prepareEntity: () => player,
        ClientConnect() {},
        PutClientInServer(player: ServerEdict) {
          sv.engineAPI.DispatchClientEvent(player, EventDelivery.reliable, VALUE_EVENT, 1);
        },
      } as unknown as Server['server']['gameAPI'];

      return { serverHost, sv, client };
    }

    /**
     * Finds the values a client was told.
     * @param client The client.
     * @returns The argument of each {@link VALUE_EVENT} in its reliable message, in order.
     */
    function toldValues(client: ServerClient): number[] {
      const bytes = [...new Uint8Array(client.message.data, 0, client.message.cursize)];
      const values: number[] = [];

      for (let index = 0; index < bytes.length; index++) {
        if (bytes[index] === Protocol.svc.clientevent && bytes[index + 1] === VALUE_EVENT) {
          values.push(bytes[index + 3]);
        }
      }

      return values;
    }

    void test('from it on a client is told what changes, before it says `begin`', () => {
      const { serverHost, sv, client } = createJoiningClient();

      // Before that the game has not told it anything that could be out of date.
      sv.engineAPI.BroadcastClientEvent(EventDelivery.reliable, VALUE_EVENT, 7);
      serverHost.spawn(asCommand({ client }));
      sv.engineAPI.BroadcastClientEvent(EventDelivery.reliable, VALUE_EVENT, 2);

      assert.equal(client.state, ServerClient.STATE.CONNECTED);
      assert.deepEqual(toldValues(client), [1, 2]);
    });

    void test('a level change ends that: events of the last map do not reach the next one', () => {
      const { serverHost, sv, client } = createJoiningClient();

      serverHost.spawn(asCommand({ client }));
      sv.engineAPI.DispatchClientEvent(client.edict, EventDelivery.expedited, VALUE_EVENT, 3);
      client.message.clear();
      // Told about the level change directly.
      client.netconnection = { SendMessage: () => 1 } as unknown as ServerClient['netconnection'];
      client.changelevel('e1m2');
      // What the next map broadcasts while it spawns its entities.
      sv.engineAPI.BroadcastClientEvent(EventDelivery.reliable, VALUE_EVENT, 4);

      assert.equal(client.message.cursize, 0);
      assert.equal(client.expedited_message.cursize, 0);
    });

    void test('the next player in the slot is not sent what the last one missed', () => {
      const { serverHost, sv, client } = createJoiningClient();

      serverHost.spawn(asCommand({ client }));
      sv.engineAPI.DispatchClientEvent(client.edict, EventDelivery.expedited, VALUE_EVENT, 3);
      client.clear();

      assert.equal(client.expedited_message.cursize, 0);
      assert.equal(client.joined, false);
    });
  });

  void describe('status', () => {
    void test('prints through a console that needs to be called as a method', () => {
      // A console of a server in a worker is an object, its methods use `this`.
      class MethodConsole {
        lines: string[] = [];
        Print(text: string) { this.lines.push(text); }
        DPrint() {}
        PrintWarning() {}
        PrintError() {}
        PrintSuccess() {}
        StartCapturing() {}
        StopCapturing() { return ''; }
      }

      const con = new MethodConsole();
      const sv = createTestServer({
        con,
        // Status prints the host name, the listen address and the number of connections.
        net: { hostname: { string: 'host' }, GetListenAddress: () => null, activeconnections: 0, time: 0 } as unknown as ServerDependencies['net'],
      });
      const { serverHost } = createTestServerHost({ server: sv });

      sv.server.active = true;
      sv.server.mapname = 'e1m1';
      sv.server.edicts = [];
      sv.svs.maxclients = 0;
      sv.svs.clients = [];

      serverHost.status(asCommand({ client: null, forward: () => false }));

      assert.ok(con.lines.some((line) => line.startsWith('map     : e1m1')));
    });

    void test('shows the measured ping and loss of a client, as `ping` shows its ping', () => {
      const printed: string[] = [];
      const sv = createTestServer({
        con: { Print(text: string) { printed.push(text); }, DPrint() {}, PrintWarning() {}, PrintError() {}, PrintSuccess() {}, StartCapturing() {}, StopCapturing: () => '' },
        net: { hostname: { string: 'host' }, GetListenAddress: () => null, activeconnections: 1, time: 60 } as unknown as ServerDependencies['net'],
      });
      const { serverHost } = createTestServerHost({ server: sv });
      const client = new ServerClient(0, sv);

      client.state = ServerClient.STATE.SPAWNED;
      // Status prints the address and the time since the connection was made.
      client.netconnection = { address: 'peer', connecttime: 0 } as unknown as ServerClient['netconnection'];
      sv.server.active = true;
      sv.server.edicts = [{}, { entity: { netname: 'Ranger' } }] as unknown as ServerEdict[];
      sv.svs.maxclients = 1;
      sv.svs.clients = [client];

      // Of four datagrams the second is lost; the acknowledgement takes 45 ms.
      for (let index = 0; index < 4; index++) {
        client.datagrams.record(1.0);
      }

      client.datagrams.acknowledge({ newest: 3, arrived: 0b101 }, 1.045);

      serverHost.status(asCommand({ client: null, forward: () => false }));

      const columns = printed.find((line) => line.includes('Ranger'))!.split('|').map((column) => column.trim());
      assert.deepEqual(columns.slice(4, 6), ['45', '25']);
      assert.equal(columns[0], '1', 'the number that `kick #` takes');

      serverHost.ping(asCommand({ client, forward: () => false }));
      assert.ok(client.message.cursize > 0);
      client.message.beginReading();

      const answers: string[] = [];

      while (client.message.readcount < client.message.cursize) {
        client.message.readByte(); // svc.print
        answers.push(client.message.readString());
      }

      assert.deepEqual(answers, ['Client ping times:\n', ' 45 Ranger\n']);
    });
  });
});
