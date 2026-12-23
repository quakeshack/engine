/**
 * Measures the server with a horde: K stub clients on a map, N monsters placed around them by `ent_create`, chasing them.
 *
 * Dev tool for `plans/many-npcs.md`, not wired into any npm script and not a test:
 *
 *   node --import tsx scripts/measure-horde.mts [map=hw_e1m2] [monsters=500] [clients=1] [frames=600] [warmup=100]
 *     [classname=monster_army] [game=hellwave] [base=librequake] [motion=still|circle] [yaw=0] [spread=monsters/20]
 *     [hold=15] [moves=1] [pace=realtime|fast] [json=0] [verbose=0]
 *
 * It boots the dedicated server's realm in Node (`createServerRuntime` and `DedicatedHost`, the real game module, the
 * navigation worker) with a simulated clock, so every frame advances the world by 50 ms, and replaces the network with a
 * driver of K stub connections. A stub signs on (`prespawn`, `spawn`, `begin`), turns on `god`, acknowledges the server's
 * datagrams, sends a usercmd every frame (standing still, or running in a circle) and counts the bytes the server sends it.
 *
 * `ent_create` places monsters only where the player sees them, and around one spot few fit, so the horde is placed in
 * `spread` batches from vantage points spread over the map (nodes of the navigation graph, farthest first): the stubs
 * take turns being moved to one, placing a batch there (what is still missing, shared among the points left) and waiting `hold` frames for it to see them and wake up, then
 * go back to where they spawned, and the horde comes after them. After `warmup` more frames it runs `frames` and prints, per
 * section of the server frame (`sv_speeds`, `ServerSpeeds`), the mean, median and 95th percentile milliseconds, and the
 * edicts, the bytes per client datagram, the entity updates left waiting, the navigation requests and the heap.
 *
 * `moves` is how many usercmds a stub sends per server frame, sharing its 50 ms: a real client sends one per frame it draws, so 3 at
 * 60 frames per second. The server moves the player once per command.
 *
 * `base` is the directory the game is mounted on (`-basedir`), `VITE_BASE_DIR` when set, else `librequake`, which
 * Hellwave needs. `pace=realtime` (default) waits out the rest of each 50 ms, as a server does, so the navigation worker answers at its
 * real rate; `pace=fast` runs the frames back to back. Loading and placing always run back to back. `json=1` prints the result as one JSON line, for collecting runs.
 * Add `--import ./scripts/drop-console.mts` after `--import tsx` to time the code without its assertions and debug output,
 * as a production build ships it; a baseline is taken that way. For attribution run it under `node --cpu-prof --import tsx scripts/measure-horde.mts ...` (the profile covers the
 * load as well), and with `--expose-gc` the heap is measured after a collection.
 *
 * The boot reads `config.cfg` and `autoexec.cfg` of the game directory as the dedicated server does, and may rebuild a
 * navigation mesh that is out of date. The configuration is never written.
 */

import process from 'node:process';
import { setImmediate as nextTick, setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

import * as WebSocketModule from 'ws';

import Cmd from '../source/engine/common/Cmd.ts';
import Con from '../source/engine/common/Console.ts';
import { eventBus } from '../source/engine/common/EventBus.ts';
import { editionOf } from '../source/engine/common/GameApiSupport.ts';
import Host from '../source/engine/common/Host.ts';
import Mod from '../source/engine/common/Mod.ts';
import WorkerManager from '../source/engine/common/WorkerManager.ts';
import workerFactories from '../source/engine/common/WorkerFactories.ts';
import { createServerRuntime } from '../source/engine/bootstrap/createServerRuntime.ts';
import DedicatedHost from '../source/engine/bootstrap/DedicatedHost.ts';
import ClientDatagrams from '../source/engine/client/ClientDatagrams.ts';
import { DatagramAcks } from '../source/engine/network/DatagramAcks.ts';
import { MoveMessage } from '../source/engine/network/MoveMessage.ts';
import { SzBuffer } from '../source/engine/network/MSG.ts';
import NET from '../source/engine/network/Network.ts';
import { BaseDriver, QSocket, type NetworkPayload } from '../source/engine/network/NetworkDrivers.ts';
import * as Protocol from '../source/engine/network/Protocol.ts';
import NodeCOM from '../source/engine/server/Com.ts';
import PlayerRollView from '../source/engine/server/PlayerRollView.ts';
import type Server from '../source/engine/server/Server.ts';
import type { ServerEdict } from '../source/engine/server/Edict.ts';
import { Navigation, NavMeshOutOfDateException } from '../source/engine/server/Navigation.ts';
import { MissingResourceError } from '../source/engine/common/Errors.ts';
import { ServerFrameSection } from '../source/engine/server/ServerSpeeds.ts';
import { flags } from '../source/shared/Defs.ts';
import Vector from '../source/shared/Vector.ts';

/** Seconds a server frame advances the world by: `sys_ticrate`'s default. */
const FRAMETIME = 0.05;

/** Milliseconds the map gets to load and start. */
const MAP_START_TIMEOUT = 60000;

/** What the command line asked for. */
interface Options {
  readonly map: string;
  readonly game: string;
  readonly base: string;
  readonly monsters: number;
  readonly clients: number;
  readonly frames: number;
  readonly warmup: number;
  readonly classname: string;
  readonly motion: 'still' | 'circle';
  readonly yaw: number;
  readonly spread: number;
  readonly hold: number;
  readonly moves: number;
  readonly pace: 'realtime' | 'fast';
  readonly json: boolean;
  readonly verbose: boolean;
}

/**
 * Reads the `key=value` arguments.
 * @returns The options, defaults filled in.
 */
function parseOptions(argv: string[]): Options {
  const values = new Map(argv.map((argument) => argument.split('=', 2) as [string, string]));
  const number = (key: string, fallback: number): number => (values.has(key) ? Number(values.get(key)) : fallback);

  return {
    map: values.get('map') ?? 'hw_e1m2',
    game: values.get('game') ?? 'hellwave',
    base: values.get('base') ?? process.env.VITE_BASE_DIR ?? 'librequake',
    monsters: number('monsters', 500),
    clients: number('clients', 1),
    frames: number('frames', 600),
    warmup: number('warmup', 100),
    classname: values.get('classname') ?? 'monster_army',
    motion: values.get('motion') === 'circle' ? 'circle' : 'still',
    yaw: number('yaw', 0),
    spread: number('spread', 0),
    hold: number('hold', 15),
    moves: number('moves', 1),
    pace: values.get('pace') === 'fast' ? 'fast' : 'realtime',
    json: values.get('json') === '1',
    verbose: values.get('verbose') === '1',
  };
}

/** A message a stub sends the server: reliable (1) or a datagram (2), and its bytes. */
interface QueuedMessage {
  readonly type: 1 | 2;
  readonly bytes: Uint8Array;
}

/**
 * One client of the benchmark: the server's end of its connection, what it sends and what it was sent.
 */
class StubClient {
  readonly number: number;
  readonly inbox: QueuedMessage[] = [];
  socket: QSocket | null = null;
  /** The datagrams it was sent: all of them arrive. */
  readonly datagrams = new ClientDatagrams();
  /** What the stub does in the coming frames, one a frame. */
  readonly actions: Array<() => void> = [];
  yaw: number;
  moveSequence = 0;
  /** The last usercmds, oldest first. */
  readonly commands: Protocol.UserCmd[] = [];
  datagramBytesThisFrame = 0;
  reliableBytesThisFrame = 0;

  constructor(number: number, yaw: number) {
    this.number = number;
    this.yaw = yaw;
  }

  /**
   * Queues console commands for the server, as one reliable message.
   */
  sendCommands(...commands: string[]): void {
    const message = new SzBuffer(1024, 'StubClient.sendCommands');

    for (const command of commands) {
      message.writeByte(Protocol.clc.stringcmd);
      message.writeString(command);
    }

    this.inbox.push({ type: 1, bytes: new Uint8Array(message.data, 0, message.cursize).slice() });
  }

  /**
   * Takes a datagram of the server, for the acknowledgement in front of the next usercmd.
   * @param data The datagram.
   */
  takeDatagram(data: SzBuffer): void {
    this.datagramBytesThisFrame += data.cursize;

    data.beginReading();
    data.readByte(); // svc.datagram, always the first message
    this.datagrams.take(DatagramAcks.readHeader(data));
  }

  /**
   * Queues a usercmd, as one datagram that repeats the ones before it, as a real client's does.
   * @param forwardmove Forward speed, 0 to stand still.
   * @param msec Duration of the command.
   */
  sendMove(forwardmove: number, msec: number): void {
    const message = new SzBuffer(MoveMessage.MAX_SIZE + ClientDatagrams.MAX_ACKS_SIZE, 'StubClient.sendMove');
    const command = new Protocol.UserCmd();

    command.msec = msec;
    command.angles[1] = this.yaw;
    command.forwardmove = forwardmove;

    this.commands.push(command);

    if (this.commands.length > MoveMessage.MAX_COMMANDS) {
      this.commands.shift();
    }

    this.moveSequence = MoveMessage.advance(this.moveSequence);

    this.datagrams.writeAcks(message);
    MoveMessage.write(message, { sequence: this.moveSequence, commands: this.commands });

    this.inbox.push({ type: 2, bytes: new Uint8Array(message.data, 0, message.cursize).slice() });
  }
}

/**
 * The network of the benchmark: hands the server one stub connection after the other and carries the stubs' messages,
 * counting what the server sends them instead of delivering it.
 */
class StubDriver extends BaseDriver {
  readonly #waiting: StubClient[] = [];
  readonly #bySocket = new Map<QSocket, StubClient>();

  override Init(): boolean {
    this.initialized = true;
    return true;
  }

  /**
   * Lets a stub connect: the server accepts it in its next frame.
   */
  connect(stub: StubClient): void {
    this.#waiting.push(stub);
  }

  override CheckNewConnections(): QSocket | null {
    const stub = this.#waiting.shift();

    if (stub === undefined) {
      return null;
    }

    const socket = this.net.NewQSocket(this);
    socket.address = `stub ${stub.number}`;
    socket.state = QSocket.STATE_CONNECTED;
    socket.canSend = true;
    stub.socket = socket;
    this.#bySocket.set(socket, stub);

    return socket;
  }

  override GetMessage(socket: QSocket): number {
    const message = this.#bySocket.get(socket)?.inbox.shift();

    if (message === undefined) {
      return 0;
    }

    this.net.message.cursize = message.bytes.length;
    new Uint8Array(this.net.message.data).set(message.bytes);

    return message.type;
  }

  override SendMessage(socket: QSocket, data: NetworkPayload): number {
    const stub = this.#bySocket.get(socket);

    if (stub !== undefined && data instanceof SzBuffer) {
      stub.reliableBytesThisFrame += data.cursize;
    }

    return 1;
  }

  override SendUnreliableMessage(socket: QSocket, data: NetworkPayload): number {
    const stub = this.#bySocket.get(socket);

    if (stub !== undefined && data instanceof SzBuffer) {
      stub.takeDatagram(data);
    }

    return 1;
  }

  override CanSendMessage(socket: QSocket): boolean {
    return socket.state === QSocket.STATE_CONNECTED;
  }

  override Close(socket: QSocket): void {
    socket.state = QSocket.STATE_DISCONNECTED;
    this.#bySocket.delete(socket);
  }
}

/** The samples of the measured frames. */
interface Samples {
  readonly sections: number[][];
  readonly total: number[];
  readonly datagramBytes: number[];
  readonly reliableBytes: number[];
  readonly waitingUpdates: number[];
}

/**
 * Picks a percentile out of samples.
 * @returns The sample at the fraction of the sorted samples, 0 for none.
 */
function percentile(samples: readonly number[], fraction: number): number {
  if (samples.length === 0) {
    return 0;
  }

  const sorted = [...samples].sort((left, right) => left - right);

  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];
}

/**
 * Averages samples. The horde thinks every second frame, so with few monsters cheap and expensive frames alternate
 * and the median jumps between the two; the mean does not.
 * @returns The mean, 0 for none.
 */
function mean(samples: readonly number[]): number {
  return samples.length === 0 ? 0 : samples.reduce((sum, sample) => sum + sample, 0) / samples.length;
}

/**
 * Counts the monsters on the server, and those of them that have an enemy (chasing or fighting).
 * @returns Both counts.
 */
function countMonsters(sv: Server): { monsters: number, withEnemy: number } {
  let monsters = 0;
  let withEnemy = 0;

  for (let index = 1; index < sv.server.num_edicts; index++) {
    const entity = sv.server.edicts[index].entity;

    if (sv.server.edicts[index].isFree() || entity === null || (entity.flags & flags.FL_MONSTER) === 0) {
      continue;
    }

    monsters++;

    if (entity.enemy !== null && entity.enemy !== undefined) {
      withEnemy++;
    }
  }

  return { monsters, withEnemy };
}

/**
 * Counts the edicts that hold an entity.
 * @returns The count.
 */
function countEdictsInUse(sv: Server): number {
  let inUse = 0;

  for (let index = 0; index < sv.server.num_edicts; index++) {
    if (!sv.server.edicts[index].isFree()) {
      inUse++;
    }
  }

  return inUse;
}

const options = parseOptions(process.argv.slice(2));

// NodeCOM reads `data/` relative to the working directory, as the dedicated server does from its own directory.
process.chdir(new URL('../', import.meta.url).pathname);

// As main-dedicated.ts does: WorkerFactories uses the browser's `new Worker(url)`.
globalThis.Worker = Worker as unknown as typeof globalThis.Worker;

eventBus.subscribe('console.print-line', (line: string, severity: string) => {
  if (options.verbose || severity === 'warning' || severity === 'error') {
    process.stderr.write(`${line}\n`);
  }
});

eventBus.subscribe('host.crash', (error: unknown) => {
  console.error(error);
  process.exit(1);
});

let clock = 0.0;
const sys = {
  Print(text: string): void {
    if (options.verbose) {
      process.stderr.write(text);
    }
  },
  FloatTime: (): number => clock,
  Quit(): never {
    process.exit(0);
  },
};

let sv!: Server;
const stubDriver: { instance: StubDriver | null } = { instance: null };

const com = new NodeCOM({ con: Con, sys, buildConfig: () => undefined, urls: () => undefined });
const net = new NET({
  con: Con,
  sys,
  dedicated: true,
  urls: () => undefined,
  serverInfo: () => ({ maxPlayers: sv.svs.maxclients, mapname: sv.server.mapname!, game: com.game }),
  webSocketModule: () => WebSocketModule,
  createDrivers: (network) => {
    stubDriver.instance = new StubDriver('stub', network);
    return [['stub', stubDriver.instance]];
  },
});

const runtime = createServerRuntime({ con: Con, sys, net, mod: Mod, com, host: Host, view: new PlayerRollView(), gameEdition: () => editionOf(com) }, true);
sv = runtime.sv;
Host.serverHost = runtime.serverHost;
// a dedicated server simulates only once a second player could be there; one stub is enough here
runtime.serverHost.simulationAllowed = true;

const host = new DedicatedHost({ com, net, sv, serverHost: runtime.serverHost, sys, urls: () => undefined, commitHash: undefined });

com.InitArgv(['measure-horde', '-basedir', options.base, '-game', options.game]);
WorkerManager.Init(workerFactories);
await host.Init();

/**
 * Runs one server frame of the simulated clock.
 * @param pace Whether to wait out the rest of the 50 ms, or only to let the navigation worker's answers in.
 */
async function frame(pace: Options['pace']): Promise<void> {
  const started = performance.now();

  clock += FRAMETIME;
  await host.Frame();

  if (pace === 'realtime') {
    await sleep(Math.max(0, FRAMETIME * 1000 - (performance.now() - started)));
  } else {
    await nextTick();
  }
}

Cmd.text += `sv_cheats 1\nmaxplayers ${options.clients}\nsv_speeds 1\nmap ${options.map}\n`;

// Wall-clock time, not frames: reading the map from a cold disk cache takes seconds, a frame without a server nothing.
const mapDeadline = performance.now() + MAP_START_TIMEOUT;

while (!sv.server.active) {
  if (performance.now() > mapDeadline) {
    throw new Error(`map ${options.map} did not start`);
  }

  await frame('fast');
}

const stubs = Array.from({ length: options.clients }, (_, index) => new StubClient(index + 1, options.yaw + index * (360 / options.clients)));
const spread = options.spread > 0 ? options.spread : Math.ceil(options.monsters / 20);

for (const stub of stubs) {
  stubDriver.instance!.connect(stub);
  stub.actions.push(
    () => {},
    () => { stub.sendCommands('prespawn'); },
    () => { stub.sendCommands(`name bench${stub.number}`, 'spawn'); },
    () => { stub.sendCommands('begin'); },
    () => {},
    () => { stub.sendCommands('god'); },
  );
}

/**
 * Finds the player entity of a stub.
 * @returns Its edict, `null` before the stub spawned.
 */
function playerOf(stub: StubClient): ServerEdict | null {
  for (const client of sv.svs.iterateSpawnedClients()) {
    if (client.netconnection === stub.socket) {
      return client.edict;
    }
  }

  return null;
}

/**
 * Reads the map's navigation mesh in this thread: the server's own `Navigation` only hands the mesh to its worker.
 * @returns The nodes, none when the map has no mesh.
 */
async function loadNavigationNodes(): Promise<ReadonlyArray<{ readonly origin: Vector }>> {
  const reader = new Navigation(sv.server.worldmodel, { con: Con, files: com, sv: null });

  try {
    await reader.load(options.map, sv.server.worldmodel!.checksum);
  } catch (error) {
    if (error instanceof NavMeshOutOfDateException) {
      process.stderr.write(`${error.message}; the horde is placed around the spawn points only, rebuild the mesh to spread it\n`);
    } else if (!(error instanceof MissingResourceError)) {
      throw error;
    }
  }

  return reader.graph.nodes;
}

const navigationNodes = await loadNavigationNodes();

/**
 * Picks the vantage points the horde is placed from: nodes of the navigation graph, each as far as possible from the
 * players and the points picked before it, so the batches spread over the map.
 * @returns The points, `count` at most.
 */
function pickVantagePoints(starts: Vector[], count: number): Vector[] {
  const nodes = navigationNodes;

  if (nodes.length === 0) {
    return starts.slice(0, count);
  }

  const nearest = nodes.map((node) => Math.min(...starts.map((start) => node.origin.distanceTo(start))));
  const picked: Vector[] = [];

  while (picked.length < count && picked.length < nodes.length) {
    let farthest = 0;

    for (let index = 1; index < nodes.length; index++) {
      if (nearest[index] > nearest[farthest]) {
        farthest = index;
      }
    }

    const origin = nodes[farthest].origin.copy();
    picked.push(origin);

    for (let index = 0; index < nodes.length; index++) {
      nearest[index] = Math.min(nearest[index], nodes[index].origin.distanceTo(origin));
    }
  }

  return picked;
}

/**
 * Plans the placing once every stub has spawned: each stub visits its share of the vantage points, places a batch of
 * the horde there with `ent_create` and waits for it to see the player and wake up, then goes back where it spawned.
 */
function planPlacing(): void {
  const players = stubs.map((stub) => playerOf(stub)!);
  // without a navigation mesh the only vantage points are where the players spawned
  const homes = players.map((player) => player.entity!.origin.copy());
  const vantagePoints = pickVantagePoints(homes, spread);
  let vantagePointsLeft = vantagePoints.length;

  // A batch is what is still missing shared among the points left, so a point with little room leaves more to the next.
  const placeBatch = (stub: StubClient): void => {
    const missing = options.monsters - countMonsters(sv).monsters;
    const batch = Math.ceil(missing / vantagePointsLeft--);

    if (batch > 0) {
      stub.sendCommands(`ent_create ${options.classname} ${batch}`);
    }
  };

  for (const [index, origin] of vantagePoints.entries()) {
    const stub = stubs[index % stubs.length];
    const player = players[index % stubs.length];

    stub.actions.push(
      () => { player.setOrigin(origin); },
      () => { placeBatch(stub); },
      ...Array.from({ length: options.hold }, () => () => {}),
    );
  }

  for (const [index, stub] of stubs.entries()) {
    stub.actions.push(() => { players[index].setOrigin(homes[index]); });
  }
}

/**
 * Sends what each stub sends this frame: the next action of its plan, and a usercmd once it spawned.
 */
function driveStubs(): void {
  for (const stub of stubs) {
    stub.datagramBytesThisFrame = 0;
    stub.reliableBytesThisFrame = 0;

    if (stub.socket === null) {
      continue;
    }

    stub.actions.shift()?.();

    if (playerOf(stub) === null) {
      continue;
    }

    if (options.motion === 'circle') {
      stub.yaw = (stub.yaw + 9.0) % 360.0;
    }

    for (let index = 0; index < options.moves; index++) {
      stub.sendMove(options.motion === 'circle' ? 200 : 0, Math.round(FRAMETIME * 1000 / options.moves));
    }
  }
}

let planned = false;

while (stubs.some((stub) => stub.socket === null || stub.actions.length > 0) || !planned) {
  if (!planned && stubs.every((stub) => stub.actions.length === 0 && playerOf(stub) !== null)) {
    planPlacing();
    planned = true;
  }

  driveStubs();
  await frame('fast');
}

for (let index = 0; index < options.warmup; index++) {
  driveStubs();
  await frame(options.pace);
}

const placed = countMonsters(sv);
const samples: Samples = { sections: [[], [], [], [], []], total: [], datagramBytes: [], reliableBytes: [], waitingUpdates: [] };
const navigation = sv.server.navigation;
const pathRequestsBefore = navigation?.pathRequestCount ?? 0;
const pathAnswersBefore = navigation?.pathAnswerCount ?? 0;

for (let index = 0; index < options.frames; index++) {
  driveStubs();
  await frame(options.pace);

  const cost = sv.speeds.lastFrame;

  for (const section of [ServerFrameSection.messages, ServerFrameSection.players, ServerFrameSection.physics, ServerFrameSection.sends, ServerFrameSection.other]) {
    samples.sections[section].push(cost.sections[section]);
  }

  samples.total.push(cost.total);

  for (const stub of stubs) {
    samples.datagramBytes.push(stub.datagramBytesThisFrame);
    samples.reliableBytes.push(stub.reliableBytesThisFrame);
  }

  let waiting = 0;

  for (const client of sv.svs.iterateSpawnedClients()) {
    waiting += client.entityUpdatesPending;
  }

  samples.waitingUpdates.push(waiting);
}

const seconds = options.frames * FRAMETIME;
const half = Math.floor(samples.total.length / 2);
const after = countMonsters(sv);

if (globalThis.gc !== undefined) {
  globalThis.gc();
}

const result = {
  map: options.map,
  game: options.game,
  clients: options.clients,
  classname: options.classname,
  monstersAsked: options.monsters,
  monstersPlaced: placed.monsters,
  monstersWithEnemy: after.withEnemy,
  monstersAtEnd: after.monsters,
  motion: options.motion,
  moves: options.moves,
  pace: options.pace,
  frames: options.frames,
  milliseconds: Object.fromEntries([
    ...(['messages', 'players', 'physics', 'sends', 'other'] as const).map((name, section) => [name, { mean: mean(samples.sections[section]), median: percentile(samples.sections[section], 0.5), p95: percentile(samples.sections[section], 0.95) }]),
    ['frame', { mean: mean(samples.total), median: percentile(samples.total, 0.5), p95: percentile(samples.total, 0.95), max: percentile(samples.total, 1.0) }],
  ]) as Record<string, { mean: number, median: number, p95: number, max?: number }>,
  frameMeanByHalf: [mean(samples.total.slice(0, half)), mean(samples.total.slice(half))],
  edictsInUse: countEdictsInUse(sv),
  edictsAllocated: sv.server.num_edicts,
  datagramBytesPerClient: { median: percentile(samples.datagramBytes, 0.5), p95: percentile(samples.datagramBytes, 0.95) },
  reliableBytesPerClientPerSecond: samples.reliableBytes.reduce((sum, bytes) => sum + bytes, 0) / options.clients / seconds,
  waitingEntityUpdates: { median: percentile(samples.waitingUpdates, 0.5), max: percentile(samples.waitingUpdates, 1.0) },
  pathsAskedPerSecond: ((navigation?.pathRequestCount ?? 0) - pathRequestsBefore) / seconds,
  pathsAnsweredPerSecond: ((navigation?.pathAnswerCount ?? 0) - pathAnswersBefore) / seconds,
  pathsOpenAtEnd: navigation?.openPathRequestCount ?? 0,
  heapMiB: process.memoryUsage().heapUsed / 1048576,
};

if (options.json) {
  process.stdout.write(`${JSON.stringify(result)}\n`);
} else {
  const lines = [
    `measure-horde: ${result.map} (${result.game}), ${result.clients} client(s) ${result.motion} with ${result.moves} move(s) a frame, ${result.monstersAsked} ${result.classname} asked, ${result.monstersPlaced} monsters placed`,
    `  ${result.frames} frames after ${options.warmup} of warm-up, paced ${result.pace}; at the end ${result.monstersAtEnd} monsters, ${result.monstersWithEnemy} with an enemy`,
    '  section      mean   median      p95  (ms per frame)',
    ...Object.entries(result.milliseconds)  .map(([name, entry]) => `  ${name.padEnd(8)} ${entry.mean.toFixed(2).padStart(8)} ${entry.median.toFixed(2).padStart(8)} ${entry.p95.toFixed(2).padStart(8)}`),
    `  frame mean of the first half ${result.frameMeanByHalf[0].toFixed(2)}, of the second ${result.frameMeanByHalf[1].toFixed(2)}: far apart, the horde has not settled`,
    `  edicts ${result.edictsInUse} in use of ${result.edictsAllocated}`,
    `  datagram ${result.datagramBytesPerClient.median} bytes per client (median), ${result.datagramBytesPerClient.p95} (p95); reliable ${result.reliableBytesPerClientPerSecond.toFixed(0)} bytes per client per second`,
    `  entity updates waiting: ${result.waitingEntityUpdates.median} (median), ${result.waitingEntityUpdates.max} (max)`,
    `  paths ${result.pathsAskedPerSecond.toFixed(1)} asked and ${result.pathsAnsweredPerSecond.toFixed(1)} answered per second, ${result.pathsOpenAtEnd} open at the end`,
    `  heap ${result.heapMiB.toFixed(0)} MiB${globalThis.gc === undefined ? ' (without --expose-gc: not collected first)' : ''}`,
  ];

  process.stdout.write(`${lines.join('\n')}\n`);
}

process.exit(0);
