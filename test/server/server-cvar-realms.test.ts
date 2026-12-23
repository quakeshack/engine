import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import { MessageChannel, Worker } from 'node:worker_threads';

import WorkerServerController from '../../source/engine/client/WorkerServerController.ts';
import Cmd from '../../source/engine/common/Cmd.ts';
import COM from '../../source/engine/common/Com.ts';
import type { ControlToServer } from '../../source/engine/common/ServerWorkerProtocol.ts';
import Cvar from '../../source/engine/common/Cvar.ts';
import { withMockEngine } from '../support/fixtures.ts';

/**
 * Runs a console line here; tokenizing it needs the static parser of COM.
 * @param line what the player typed
 * @returns settles when the line was handled
 */
async function typeLine(line: string): Promise<void> {
  await withMockEngine({ COM, Con: { Print() {}, DPrint() {} }, Host: { frametime: 0.1 }, SV: {} }, async () => {
    await Cmd.ExecuteString(line);
  });
}

const REALM = new URL('../support/serverCvarRealm.ts', import.meta.url);

const INIT = Object.freeze({
  searchpaths: [], gamedir: null, game: 'id1', urls: {}, engineVersion: 'test', edition: { registered: true }, argv: [], buildConfig: undefined,
});

/** The controller of a realm started by {@link createRealms}, and ways to look into the other realm and play the part of its game. */
interface TestRealm {
  controller: WorkerServerController;
  /** What the server printed through the controller. */
  prints: string[];
  /** The value of a cvar in the server's realm, `null` when it has no such cvar. */
  get(name: string): Promise<string | null>;
  /** The value a cvar of the server's realm keeps for its next map, `null` when none waits. */
  pending(name: string): Promise<string | null>;
  /** Makes the game in the server's realm set a cvar. */
  gameSets(name: string, value: string): Promise<string>;
  /** Makes the server's realm start its next map, as far as the cvars are concerned. */
  startMap(): Promise<string>;
  /** The console lines the server's realm ran, with who ran them. */
  executed(): Promise<string[]>;
  /** Sends a raw control message as the server would. */
  send(message: ControlToServer): void;
  close(): Promise<void>;
}

/**
 * Starts a server realm in a real worker thread and a controller for it in this one. The two realms have
 * separate cvar tables, which is the point: nothing here is shared but the port.
 * @param [options] cvars this realm has before the console is attached
 * @returns the controller and ways to look into the other realm
 */
async function createRealms({ own = {} }: { own?: Record<string, string> } = {}): Promise<TestRealm> {
  for (const [name, value] of Object.entries(own)) {
    new Cvar(name, value);
  }

  const channel = new MessageChannel();
  const worker = new Worker(REALM);
  const probes = new Map<number, (value: unknown) => void>();
  let nextProbe = 1;
  const prints: string[] = [];

  channel.port1.addEventListener('message', (event) => {
    const result = (event as MessageEvent<{ probeResult?: { id: number; value: unknown } }>).data?.probeResult;

    if (result !== undefined) {
      probes.get(result.id)?.(result.value);
    }
  });

  const probe = (message: object) => new Promise<unknown>((resolve) => {
    const id = nextProbe++;

    probes.set(id, resolve);
    channel.port1.postMessage({ probe: { id, ...message } });
  });

  const controller = new WorkerServerController({
    worker: {
      postMessage: (message: unknown, transfer?: readonly Transferable[]) => { worker.postMessage(message, transfer as Parameters<Worker['postMessage']>[1]); },
      shutdown: async () => { await worker.terminate(); },
    },
    // Node's channel and the DOM's differ in types only.
    channel: channel as unknown as { port1: MessagePort; port2: MessagePort },
    createInit: () => INIT,
    con: { Print: (t: string) => prints.push(t), PrintSuccess() {}, PrintWarning: (t: string) => prints.push(t), PrintError() {}, DPrint() {} },
    isConnected: () => false,
    operatorName: () => 'Ranger',
    onNoclipAnglehack() {},
    onSessionRequest() {},
    publish() {},
    onError() {},
    onCrash() {},
  });

  await controller.init();

  return {
    controller,
    prints,
    get: (name: string) => probe({ kind: 'get', name }) as Promise<string | null>,
    pending: (name: string) => probe({ kind: 'pending', name }) as Promise<string | null>,
    gameSets: (name: string, value: string) => probe({ kind: 'set', name, value }) as Promise<string>,
    startMap: () => probe({ kind: 'start-map' }) as Promise<string>,
    executed: () => probe({ kind: 'executed' }) as Promise<string[]>,
    send: (message: ControlToServer) => { channel.port1.postMessage({ control: message }); },
    async close() {
      await controller.dispose();
      channel.port1.close();
    },
  };
}

/**
 * @param condition what to wait for
 * @returns settles once it holds
 */
async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.ok(condition(), 'condition was not met in time');
}

void describe('cvars and commands across two realms', () => {
  const realms: TestRealm[] = [];

  beforeEach(() => {
    Cvar.Shutdown();
    Cmd.Init();
  });

  afterEach(async () => {
    for (const realm of realms.splice(0)) {
      await realm.close();
    }

    Cvar.realmState = null;
    Cvar.Shutdown();
  });

  after(() => {
    Cmd.Init();
  });

  /**
   * @param [options] see createRealms
   * @returns the realms, closed when the test ends
   */
  async function open(options?: Parameters<typeof createRealms>[0]): Promise<TestRealm> {
    const realm = await createRealms(options);

    realms.push(realm);

    return realm;
  }

  void test('the cvars of the server exist here before the first console command', async () => {
    const realm = await open();

    assert.equal(Cvar.FindVar('sv_gravity'), null, 'not before the console is attached');

    realm.controller.attachConsole();

    assert.equal(Cvar.FindVar('sv_gravity')!.string, '800');
    assert.equal(Cvar.FindVar('sv_gravity')!.description, 'Gravity.');
    assert.ok(Cmd.HasCommand('status'));
    assert.ok(Cmd.HasCommand('maxplayers'));
  });

  void test('a write here is visible to server code before its next frame', async () => {
    const realm = await open();

    realm.controller.attachConsole();
    Cvar.FindVar('sv_gravity')!.set('400');

    // The probe is behind the write on the same port, so the answer shows what the next frame would see.
    assert.equal(await realm.get('sv_gravity'), '400');
  });

  void test('a write of the game shows up here without anyone asking', async () => {
    const realm = await open();

    realm.controller.attachConsole();
    await realm.gameSets('sv_gravity', '300');
    await until(() => Cvar.FindVar('sv_gravity')!.string === '300');

    assert.equal(Cvar.FindVar('sv_gravity')!.string, '300');
  });

  void test('archived cvars of the server are written to the configuration', async () => {
    const realm = await open();

    realm.controller.attachConsole();
    Cvar.FindVar('sv_gravity')!.set('450');

    assert.match(Cvar.WriteVariables(), /seta "sv_gravity" "450"/);
  });

  void test('read-only is enforced by the server, even when the page is asked to change it', async () => {
    const realm = await open();

    realm.controller.attachConsole();
    realm.send({ kind: 'cvar-set', name: 'registered', value: '1' });

    assert.equal(await realm.get('registered'), '0');
  });

  void test('a cheat variable cannot be changed from here while the server has no cheats', async () => {
    const realm = await open();

    realm.controller.attachConsole();
    realm.send({ kind: 'cvar-set', name: 'nav_debug_path', value: '1' });

    assert.equal(await realm.get('nav_debug_path'), '0');
    await until(() => Cvar.FindVar('nav_debug_path')!.string === '0');
  });

  void test('the answer of the server puts a refused change right again here', async () => {
    const realm = await open();

    realm.controller.attachConsole();
    // Bypassing the checks of the console, as a script that sets the value directly would.
    Cvar.FindVar('nav_debug_path')!.set('1');
    assert.equal(await realm.get('nav_debug_path'), '0');
    await until(() => Cvar.FindVar('nav_debug_path')!.string === '0');
  });

  // Set in the menu, where nothing forbids it, and reset by the page as soon as the server says it has no cheats.
  void test('a cheat variable goes back to its default also when the server has no cheats', async () => {
    const realm = await open({ own: { net_fakeloss: '0' } });

    realm.controller.attachConsole();
    await realm.gameSets('net_fakeloss', '0.2');
    await until(() => Cvar.FindVar('net_fakeloss')?.string === '0.2');

    Cvar.FindVar('net_fakeloss')!.reset();

    assert.equal(await realm.get('net_fakeloss'), '0');
    assert.equal(Cvar.FindVar('net_fakeloss')!.string, '0');
  });

  void test('a variable both realms have keeps the value of this one', async () => {
    const realm = await open({ own: { developer: '2' } });

    realm.controller.attachConsole();

    assert.equal(await realm.get('developer'), '2');
    assert.equal(Cvar.FindVar('developer')!.string, '2');
  });

  void test('a command only the server has is sent over, with the name of the player', async () => {
    const realm = await open();

    realm.controller.attachConsole();
    await typeLine('maxplayers 4');

    assert.deepEqual(await realm.executed(), ['maxplayers 4 as Ranger']);
  });

  void test('a command both realms have stays here', async () => {
    const realm = await open();
    let ran = 0;

    Cmd.AddCommand('status', () => { ran++; });
    realm.controller.attachConsole();
    await typeLine('status');

    assert.equal(ran, 1);
    assert.deepEqual(await realm.executed(), []);
  });

  void describe('a latched variable (LATCH)', () => {
    /** Makes this realm one that runs a map, as a client connected to the server does. */
    function runMapHere(): void {
      Cvar.realmState = { isServerActive: () => true, reportedCheats: () => undefined, isMapRunning: () => true };
    }

    void test('a change here while both run a map waits for the next map on both sides', async () => {
      const realm = await open();

      realm.controller.attachConsole();
      runMapHere();

      const rounds = Cvar.FindVar('hw_rounds')!;

      rounds.set('4');

      assert.equal(await realm.get('hw_rounds'), '10');
      assert.equal(await realm.pending('hw_rounds'), '4');
      await until(() => rounds.pending === '4');
      assert.equal(rounds.string, '10');
      assert.match(Cvar.WriteVariables(), /seta "hw_rounds" "4"/);
    });

    void test('the next map of the server puts the value in effect here too', async () => {
      const realm = await open();

      realm.controller.attachConsole();
      runMapHere();
      Cvar.FindVar('hw_rounds')!.set('4');
      await realm.get('hw_rounds');
      await realm.startMap();

      const rounds = Cvar.FindVar('hw_rounds')!;

      await until(() => rounds.string === '4');
      assert.equal(rounds.pending, null);
      assert.equal(await realm.pending('hw_rounds'), null);
    });

    void test('a change here while no map runs here is latched by the server, which decides, and shown so here', async () => {
      const realm = await open();

      realm.controller.attachConsole();

      const rounds = Cvar.FindVar('hw_rounds')!;

      rounds.set('4');
      assert.equal(rounds.string, '4', 'no map here, so it applies here at first');

      await until(() => rounds.string === '10');
      assert.equal(rounds.pending, '4');
      assert.equal(await realm.pending('hw_rounds'), '4');
    });

    void test('dropping what waits here drops it on the server', async () => {
      const realm = await open();

      realm.controller.attachConsole();
      runMapHere();

      const rounds = Cvar.FindVar('hw_rounds')!;

      rounds.set('4');
      await until(() => rounds.pending === '4');
      rounds.set('10');

      assert.equal(await realm.pending('hw_rounds'), null);
      assert.equal(await realm.get('hw_rounds'), '10');
    });

    void test('a latched change of the game shows up here with both values', async () => {
      const realm = await open();

      realm.controller.attachConsole();
      await realm.gameSets('hw_rounds', '6');

      const rounds = Cvar.FindVar('hw_rounds')!;

      await until(() => rounds.pending === '6');
      assert.equal(rounds.string, '10');
      assert.equal(await realm.get('hw_rounds'), '10', 'the value in effect stays on the server too');
    });

    void test('what waits on the server before the console is attached is there when it is', async () => {
      const realm = await open();

      // The answer of the probe comes behind the report of the change, on the same port.
      await realm.gameSets('hw_rounds', '6');
      realm.controller.attachConsole();

      const rounds = Cvar.FindVar('hw_rounds')!;

      assert.equal(rounds.string, '10');
      assert.equal(rounds.pending, '6');
    });
  });

  void test('the cvars stay with their values, but cannot be changed, once the server is gone', async () => {
    const realm = await open();

    realm.controller.attachConsole();
    Cvar.FindVar('sv_gravity')!.set('500');
    await realm.get('sv_gravity');
    await realm.controller.dispose();

    const cvar = Cvar.FindVar('sv_gravity');

    assert.equal(cvar!.string, '500');
    assert.ok((cvar!.flags & Cvar.FLAG.READONLY) !== 0);
  });
});
