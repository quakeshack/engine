import Q from '../../shared/Q.ts';
import * as Def from '../common/Def.ts';
import * as Protocol from '../network/Protocol.ts';
import Cmd, { ConsoleCommand } from '../common/Cmd.ts';
import { Pmove, type PmovePlayer } from '../common/Pmove.ts';
import type { ClientEdict } from './ClientEntities.ts';
import { eventBus } from '../common/EventBus.ts';
import { intermissionMode, solid } from '../../shared/Defs.ts';
import ClientDemos from './ClientDemos.ts';
import { ClientPlayerState } from './ClientMessages.ts';
import VID from './VID.ts';
import { clientRuntimeState, clientStaticState, moduleEventBus } from './ClientState.ts';
import ClientConnection, { type IdentityCvars } from './ClientConnection.ts';
import ClientLifecycle from './ClientLifecycle.ts';
import { BrushModel } from '../common/model/BSP.ts';
import type { ServerController } from '../common/ServerController.ts';
import Con from '../common/Console.ts';
import clientCvars from './ClientCvars.ts';
import { clientCollision, clientPmove } from './ClientPhysics.ts';
import Host from '../common/Host.ts';
import Draw from './Draw.ts';
import GameModule from '../common/GameModule.ts';
import { engineApi } from './PageServices.ts';

export default class CL {
  static set serverController(serverController: ServerController) {
    clientStaticState.serverController = serverController;
  }

  // Built by `Init()`: both read the client, so creating them while this module is still being evaluated would make
  // the order modules load in matter.
  static #clientDemos: ClientDemos = null!;
  static #connection: ClientConnection = null!;

  // Read on use: this module is part of a cycle with the one that creates the state, so it must not touch it while it is being evaluated.
  static get cls(): typeof clientStaticState {
    return clientStaticState;
  }

  static get state(): typeof clientRuntimeState {
    return clientRuntimeState;
  }

  static get moduleEventBus(): typeof moduleEventBus {
    return moduleEventBus;
  }
  static nullcmd = new Protocol.UserCmd();

  static StartDemos(demos: string[]): void {
    CL.#clientDemos.startDemos(demos);
  }

  static async StartPlayback(demoname: string, timedemo = false): Promise<void> {
    await CL.#clientDemos.startPlayback(demoname, timedemo);
  }

  static StartRecording(demoname: string, forcetrack = -1): void {
    CL.#clientDemos.startRecording(demoname, forcetrack);
  }

  static async StopRecording(): Promise<void> {
    await CL.#clientDemos.stopRecording();
  }

  static NextDemo(): void {
    CL.#clientDemos.playNext();
  }

  static Init(): void {
    CL.#clientDemos = new ClientDemos();
    CL.#connection = new ClientConnection({ clientDemos: CL.#clientDemos });
    CL.cls.bindClientDemos(CL.#clientDemos);

    eventBus.subscribe('server.spawning', () => {
      CL.SetConnectingStep(1, 'Spawning server');
    });

    eventBus.subscribe('server.spawned', () => {
      CL.SetConnectingStep(3, 'Spawning server');
    });

    ClientLifecycle.init();
  }

  static SetConnectingStep(percentage: number | null, message: string | null): void {
    CL.#connection.setConnectingStep(percentage, message);
  }

  static GetMessage(): number {
    return CL.#connection.getMessage();
  }

  static SendCmd(): void {
    CL.#connection.sendCmd();
  }

  static ResetCheatCvars(): void {
    CL.#connection.resetCheatCvars();
  }

  static ClearState(): void {
    CL.#connection.clearState();
  }

  static ConfigureConnectionIdentity(cvars: IdentityCvars): void {
    CL.#connection.configureIdentityCvars(cvars);
  }

  static get connection(): ClientConnection {
    console.assert(CL.#connection !== null, 'CL.Init() must have run before the connection is used');

    return CL.#connection;
  }

  static ReadFromServer(): void {
    CL.connection.readFromServer();
  }

  static ParseServerMessage(): void {
    CL.connection.parseServerMessage();
  }

  static PrintLastServerMessages(): void {
    CL.connection.printLastServerMessages();
  }

  static Disconnect(this: void): void {
    CL.#connection.disconnect();
  }

  static CheckConnectingState(): void {
    CL.#connection.checkConnectingState();
  }

  static Connect(host: string): void {
    CL.#connection.connect(host);
  }

  static SignonReply(): void {
    CL.#connection.signonReply();
  }

  static Stop_f = class StopRecordingCommand extends ConsoleCommand {
    async run(): Promise<void> {
      if (this.client) {
        return;
      }

      await CL.StopRecording();
    }
  };

  static Record_f = class StartRecordingCommand extends ConsoleCommand {
    run(demoname?: string, map?: string, track?: string): void {
      if (this.client) {
        return;
      }

      if (demoname === undefined) {
        Con.Print('Usage: record <demoname> [<map> [cd track]]\n');
        return;
      }

      if (demoname.indexOf('..') !== -1) {
        Con.PrintWarning('Relative pathnames are not allowed.\n');
        return;
      }

      if (map === undefined && CL.cls.state === Def.clientConnectionState.connected) {
        Con.PrintWarning('Can not record - already connected to server\nClient demo recording must be started before connecting\n');
        return;
      }

      if (map !== undefined) {
        void Cmd.ExecuteString('map ' + map);
      }

      CL.StartRecording(demoname, Q.atoi(track || '0'));
    }
  };

  static StartDemos_f = class StartDemosCommand extends ConsoleCommand {
    run(...demos: string[]): void {
      if (this.client) {
        return;
      }

      if (demos.length === 0) {
        Con.Print('Usage: startdemos <demoname1> [<demoname2> ...]\n');
        return;
      }

      Con.Print(demos.length + ' demo(s) in loop\n');

      Host.ScheduleForNextFrame(() => {
        CL.StartDemos(demos);
      });
    }
  };

  static Demos_f = class NextDemoCommand extends ConsoleCommand {
    run(): void {
      const demonum = clientStaticState.demonum === -1 ? 1 : clientStaticState.demonum;

      // Disconnecting opens the menu, which stops the loop, so the place in it is set afterwards.
      CL.Disconnect();
      clientStaticState.demonum = demonum;
      CL.NextDemo();
    }
  };

  static StopDemo_f = class StopPlaybackCommand extends ConsoleCommand {
    run(): void {
      if (this.client) {
        return;
      }

      if (!CL.cls.demoplayback) {
        return;
      }

      // Disconnecting stops the playback and shuts the client game of the demo down.
      CL.Disconnect();
    }
  };

  static PlayDemo_f = class StartPlaybackCommand extends ConsoleCommand {
    async run(demoname?: string): Promise<void> {
      if (this.client) {
        return;
      }

      if (demoname === undefined) {
        Con.Print('Usage: playdemo <demoname>\n');
        return;
      }

      CL.Disconnect();
      await CL.StartPlayback(demoname);
    }
  };

  static TimeDemo_f = class TimeDemoCommand extends ConsoleCommand { // private
    async run(demoname?: string): Promise<void> {
      if (this.client) {
        return;
      }

      if (demoname === undefined) {
        Con.Print('Usage: timedemo <demoname>\n');
        return;
      }

      CL.Disconnect();
      await CL.StartPlayback(demoname, true);
    }
  };

  static Rcon_f = class RconCommand extends ConsoleCommand {
    run(...args: string[]): void { // private
      if (args.length === 0) {
        Con.Print('Usage: rcon <command>\n');
        return;
      }

      const password = clientCvars.rcon_password.string;

      if (!password) {
        Con.Print('You must set \'rcon_password\' before issuing an rcon command.\n');
        return;
      }

      CL.cls.message.writeByte(Protocol.clc.rconcmd);
      CL.cls.message.writeString(password);
      CL.cls.message.writeString(this.args!.substring(5));
    }
  };

  /**
   * Draws the loading screen while connecting or changing level: the game's, or a plain one when it has none.
   */
  static Draw(): void { // public, called by ScreenFrame
    if (!CL.cls.changelevel && !CL.cls.connecting) {
      return;
    }

    Draw.BlackScreen();

    if (GameModule.active?.ClientGameAPI.DrawLoading?.(engineApi, CL.cls.connecting)) {
      return;
    }

    if (CL.cls.changelevel) {
      Draw.String(VID.width / 2 - 96, VID.height / 2 - 32, 'Loading', 3.0); // TODO: use the loading graphic
    }

    if (CL.cls.connecting) {
      const x0 = VID.width / 2 - 36 * 8;
      const y0 = VID.height - 96;
      Draw.StringWhite(x0, y0 + 48, CL.cls.connecting.message);

      const len = 30;
      const p = CL.cls.connecting.percentage;
      Draw.String(x0, y0 + 24, `[${'#'.repeat(p / 100 * len).padEnd(len, '_')}] ${p.toFixed(0).padStart(3, ' ')}%`, 2.0);
    }
  }

  static DrawHUD(): void {
    const gameAPI = CL.state.gameAPI;

    if (!gameAPI) {
      return;
    }

    if (clientCvars.nohud.value === 0) {
      gameAPI.draw();
    }

    gameAPI.drawOverlay?.();
  }

  static ClientFrame(): void {
    if (CL.cls.signon !== 4) {
      return; // not ready yet
    }

    if (CL.state.gameAPI) {
      CL.state.gameAPI.startFrame();
    }

    CL.state.clientEntities.think();
  }

  static ServerInfo_f(this: void): void { // private
    if (CL.cls.state !== Def.clientConnectionState.connected) {
      Con.Print('Can\'t "serverinfo", not connected\n');
      return;
    }

    for (const [key, value] of Object.entries(CL.cls.serverInfo)) {
      Con.Print(`${key}: ${value}\n`);
    }
  }

  static MoveAround_f(this: void): void { // private
    if (CL.cls.state !== Def.clientConnectionState.connected) {
      Con.Print('Can\'t "movearound", not connected\n');
      return;
    }

    if (CL.cls.signon !== 4) {
      Con.Print('You must wait for the server to send you the map before moving around.\n');
      return;
    }

    if (CL.cls.movearound !== null) {
      clearInterval(CL.cls.movearound);
      CL.cls.movearound = null;
      Con.Print('Stopped moving around.\n');
      return;
    }

    CL.cls.movearound = setInterval(() => {
      if (CL.cls.state !== Def.clientConnectionState.connected) {
        Con.Print('No longer connected, stopped moving around.\n');
        clearInterval(CL.cls.movearound!);
        CL.cls.movearound = null;
        return;
      }

      if (Math.random() < 0.1) {
        if (Math.random() < 0.5) {
          Cmd.text += '+back; wait; -back;\n';
        } else {
          Cmd.text += '+forward; wait; -forward;\n';
        }
      }

      if (Math.random() < 0.5) {
        Cmd.text += '+jump; wait; -jump;\n';
      }

      if (Math.random() < 0.2) {
        Cmd.text += '+attack; wait; -attack;\n';
      }
    }, 1000);

    Con.Print('Started moving around.\n');
  }

  static AppendChatMessage(name: string, message: string, direct: boolean): void { // private
    eventBus.publish('client.chat.message', name, message, direct);
  }

  static PredictMove(): void { // public, by Host.js
    CL.state.time = Host.realtime - CL.state.latency;
    CL.state.predicted = false;

    if (clientCvars.nopred.value !== 0) {
      return;
    }

    if (CL.cls.demoplayback) {
      return;
    }

    if (CL.state.intermission !== intermissionMode.NONE) {
      // The server freezes the player entity during intermission (movetype
      // none, fixed origin) and never re-sends its origin. Prediction has no
      // notion of that and would keep replaying gravity/collision from the
      // fixed base every frame, producing visible camera jitter.
      return;
    }

    const playerEntity = CL.state.playerentity;
    if (!playerEntity) {
      return;
    }

    if (!clientPmove.physents.length) {
      return;
    }

    // figure out how many unacknowledged commands we need to replay
    const ack = CL.state.acknowledgedMoveSequence;
    const pending = CL.#countPendingCommands();

    if (pending === 0) {
      return;
    }

    // get a player move instance
    const pmove = clientPmove.newPlayerMove();

    // build the initial “from” state from the last server-confirmed position
    const from = new ClientPlayerState(pmove);
    from.origin.set(playerEntity.msg_origins[0]);
    from.velocity.set(playerEntity.msg_velocity[0]);
    from.onground = CL.state.onground ? 0 : null;
    // use server-acknowledged PM state for prediction base — these arrive
    // alongside the move ack in clientdata and are more reliable than the
    // playerstate array (which may not be populated for the local player)
    from.pmFlags = CL.state.ackedPmFlags;
    from.pmTime = CL.state.ackedPmTime;
    from.oldbuttons = CL.state.ackedPmOldButtons;
    from.pmType = CL.state.ackedPmType;
    from.waterjumptime = CL.state.playerstate?.waterjumptime ?? 0;

    const to = new ClientPlayerState(pmove);

    // replay each unacknowledged command
    for (let i = 1; i <= pending; i++) {
      const seq = (ack + i) & 0xFF;
      const slot = CL.state.cmdBuffer[seq & Protocol.CMD_BUFFER_MASK];
      const cmd = slot.cmd;

      CL.PredictUsercmd(pmove, from, to, cmd);

      // swap from ← to for the next iteration
      from.origin.set(to.origin);
      from.velocity.set(to.velocity);
      from.angles.set(to.angles);
      from.onground = to.onground;
      from.pmFlags = to.pmFlags;
      from.pmTime = to.pmTime;
      from.oldbuttons = to.oldbuttons;
      from.pmType = to.pmType;
      from.waterjumptime = to.waterjumptime;
    }

    // apply predicted position to the player entity for rendering
    playerEntity.origin.set(to.origin);
    playerEntity.velocity.set(to.velocity);
    CL.state.predicted = true;
  }

  /**
   * Counts the commands the server has not acknowledged yet, the ones prediction replays.
   * @returns The count, 0 also when there are more than the client remembers (something went wrong) and it cannot predict.
   */
  static #countPendingCommands(): number {
    const pending = (CL.state.moveSequence - CL.state.acknowledgedMoveSequence) & 0xFF;

    return pending > Protocol.CMD_BUFFER_SIZE ? 0 : pending;
  }

  /**
   * Populates clientPmove with the solid entities from the client entity list that the player can reach with the
   * commands prediction is about to replay.
   */
  static #setupPredictionPhysents(playerEntity: ClientEdict): void {
    const pm = clientPmove;
    pm.clearEntities();

    const pending = CL.#countPendingCommands();

    if (pending === 0) {
      return;
    }

    let msec = 0;

    for (let i = 1; i <= pending; i++) {
      msec += CL.state.cmdBuffer[(CL.state.acknowledgedMoveSequence + i) & Protocol.CMD_BUFFER_MASK].cmd.msec;
    }

    pm.limitReach(playerEntity.msg_origins[0], playerEntity.msg_velocity[0], msec, pending);

    const entities = CL.state.clientEntities.entities;
    const playerEntNum = CL.state.viewentity;

    for (let i = 1; i < entities.length; i++) {
      const ent = entities[i];
      if (!ent || ent.free || ent.num === playerEntNum) {
        continue;
      }

      // nothing to predict here, skip (otherwise Pmove will hail with NaNs and Infinities)
      if (ent.origin.isInfinite() || ent.angles.isInfinite()) {
        continue;
      }

      if (!Pmove.canBlock(ent)) {
        continue;
      }

      const model = (ent.solid === solid.SOLID_BSP && ent.model instanceof BrushModel)
        ? ent.model : null;
      const mesh = ent.solid === solid.SOLID_MESH ? clientCollision.createMoveBlocker({ entity: ent }) : null;

      pm.addEntity(ent, model, mesh);
    }
  }

  static PredictUsercmd(pmove: PmovePlayer, from: ClientPlayerState, to: ClientPlayerState, u: Protocol.UserCmd): void { // private
    // split long commands
    if (u.msec > 50) {
      const mid = new ClientPlayerState(pmove);
      const split = u.copy();
      split.msec /= 2;
      CL.PredictUsercmd(pmove, from, mid, split);
      CL.PredictUsercmd(pmove, mid, to, split);
      return;
    }

    pmove.origin.set(from.origin);
    pmove.angles.set(u.angles);
    pmove.velocity.set(from.velocity);

    pmove.oldbuttons = from.oldbuttons;
    pmove.waterjumptime = from.waterjumptime;
    pmove.pmFlags = from.pmFlags;
    pmove.pmTime = from.pmTime;
    // Seeded from the server-acknowledged pmType (see ClientMessages.parseClient),
    // which already resolves dead/noclip/normal with the server's precedence
    // (PmovePlayer.resolvePmType), so a noclip/spectating player predicts
    // free-fly movement instead of ordinary gravity/collision. pmove.dead is
    // intentionally left at its default false — the old read of a legacy
    // health stat was never populated by any current protocol handler, so it
    // was always true and silently forced every prediction into
    // PM_TYPE.DEAD, overriding this.
    pmove.pmType = from.pmType;

    pmove.cmd.set(u);

    pmove.move();

    to.waterjumptime = pmove.waterjumptime;
    to.oldbuttons = pmove.cmd.buttons;
    to.pmFlags = pmove.pmFlags;
    to.pmTime = pmove.pmTime;
    to.pmType = pmove.pmType;
    to.origin.set(pmove.origin);
    to.velocity.set(pmove.velocity);
    to.angles.set(pmove.angles);
    to.onground = pmove.onground;
    to.weaponframe = from.weaponframe;
  }

  /**
   * Fills the world that `PredictMove` moves the player in: the map and the solid entities in reach. Has to be called
   * before every `PredictMove`, nothing else reads it.
   */
  static SetUpPlayerPrediction(): void { // public, by Host.js
    if (clientCvars.nopred.value !== 0 || CL.cls.demoplayback) {
      clientPmove.clearEntities();
      return;
    }

    if (CL.state.playerentity === null) {
      clientPmove.clearEntities();
      return;
    }

    if (!clientPmove.physents.length && CL.state.worldmodel !== null) {
      clientPmove.setWorldmodel(CL.state.worldmodel);
    }

    if (!clientPmove.physents.length) {
      return;
    }

    CL.#setupPredictionPhysents(CL.state.playerentity);
  }
}
