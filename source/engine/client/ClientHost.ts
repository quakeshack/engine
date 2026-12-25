/*
 * ClientHost: the client half of the old Host.
 *
 * Owns the client frame and the console commands that start, change and leave a game from the
 * player's side. It never touches the server directly: the game it hosts locally is driven
 * through `clientStaticState.serverController`.
 */

 

import * as Def from '../common/Def.ts';
import * as Protocol from '../network/Protocol.ts';
import Cmd, { ConsoleCommand } from '../common/Cmd.ts';
import Cvar from '../common/Cvar.ts';
import { HostError } from '../common/Errors.ts';
import PlayerColors from '../common/PlayerColors.ts';
import type { SessionRequest } from '../common/ServerController.ts';
import Particles, { type SerializedParticle } from './renderer/effects/Particles.ts';
import type { SerializedClientEntity } from './ClientEntities.ts';
import type { AliasModel } from '../common/model/AliasModel.ts';
import type { ServerSaveState, ViewthingState } from '../common/ServerController.ts';
import { eventBus } from '../common/EventBus.ts';
import Vector from '../../shared/Vector.ts';
import { content, intermissionMode } from '../../shared/Defs.ts';
import CDAudio from './CDAudio.ts';
import InviteCommand from './InviteCommand.ts';
import NavigationDebug from './NavigationDebug.ts';
import Q from '../../shared/Q.ts';
import { KeyDestination } from './Key.ts';
import Con from '../common/Console.ts';
import { clientRuntimeState, clientStaticState } from './ClientState.ts';
import clientCvars from './ClientCvars.ts';
import CL from './CL.ts';
import R from './R.ts';
import M from './Menu.ts';
import Host from '../common/Host.ts';
import GameModule from '../common/GameModule.ts';
import WorkerManager from '../common/WorkerManager.ts';
import PlatformWorker from '../common/PlatformWorker.ts';
import { Pmove } from '../common/Pmove.ts';
import { ModelScope, ModelType } from '../common/Mod.ts';
import Mod from '../common/Mod.ts';
import Chase from './Chase.ts';
import VID from './VID.ts';
import GL, { GLTexture } from './GL.ts';
import rendererCvars from './renderer/resources/RendererCvars.ts';
import { SpriteImageDecoding } from './renderer/sprite/SpriteImageDecoding.ts';
import ClientLifecycle from './ClientLifecycle.ts';
import ConsoleOverlay from './ConsoleOverlay.ts';
import SaveSlots from './menu/SaveSlots.ts';
import Draw from './Draw.ts';
import IN from './IN.ts';
import Key from './Key.ts';
import S from './Sound.ts';
import ScreenFrame from './screen/ScreenFrame.ts';
import PitchDrift from './view/PitchDrift.ts';
import FirstPersonView from './view/FirstPersonView.ts';
import { buildConfig, com, net, urls } from './PageServices.ts';
import Sys from './Sys.ts';
import Camera from './renderer/scene/Camera.ts';
import FrameProfiler from './FrameProfiler.ts';
import Visibility from './renderer/scene/Visibility.ts';
import VoiceChat from './voice/VoiceChat.ts';

/** A savegame file: the server's half and what only the client knows. */
export interface SavegameState extends ServerSaveState {
  readonly comment: string | null;
  readonly clientdata: string | null;
  readonly particles: SerializedParticle[];
  readonly clientEntities: SerializedClientEntity[];
}

/**
 * Client runtime facade: frame loop and the player's session commands.
 */
export default class ClientHost {
  /**
   * Hooks the client up to the local server's life cycle. Call once, after the page's services are installed.
   */
  static Init(): void {
    // Kicks issued from the local console are issued by the local player.
    if (Host.serverHost !== null) {
      Host.serverHost.getLocalOperatorName = () => clientCvars.name.string;
    }

    NavigationDebug.Init();

    // What the shared console and variables need to know about the server this client is connected to.
    Cmd.forwardToServer = (command) => ClientHost.ForwardToServer(command);
    Cvar.realmState = {
      // A remote server runs no local server controller: being connected to it counts as well. A demo is no server.
      isServerActive: () => clientStaticState.serverController.state.active
        || (clientStaticState.state === Def.clientConnectionState.connected && !clientStaticState.demoplayback),
      reportedCheats: () => clientStaticState.serverInfo?.sv_cheats,
      // A demo counts: its map was set up with the values in effect, too.
      isMapRunning: () => clientRuntimeState.worldmodel !== null,
    };

    Cmd.AddCommand('invite', InviteCommand);

    // Hints for the host of an online game, once the server is up and the player is in.
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    eventBus.subscribe('server.spawned', async () => {
      await Q.sleep(5000);

      if (!net.listening) {
        return;
      }

      Con.PrintSuccess('Online multiplayer game has been created!\n');
    });

    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    eventBus.subscribe('client.signon', async (signon: number) => {
      if (signon !== 4) {
        return;
      }

      await Q.sleep(5000);

      if (!net.listening) {
        return;
      }

      const key = Key.BindingToString('invite');

      if (key) {
        Con.Print(`Press "${key}" to invite others.\n`);
        return;
      }

      Con.Print('Use "invite" command to print the invite message.\n');
    });

    // A local client leaves together with its server.
    eventBus.subscribe('server.shutting-down', () => {
      // A page that is closing has nothing left to leave: the renderer and the sound are gone already.
      if (!Host.isdown && clientStaticState.state === Def.clientConnectionState.connected) {
        CL.Disconnect();
      }
    });
  }

  /**
   * Boots the page: command and variable tables, the file system, the game module, the renderer, sound, input and
   * the menu, then runs the configuration. The server is either in this thread (`SV`) or in a worker.
   */
  static async Boot(): Promise<void> {
    Host.oldrealtime = Sys.FloatTime();

    // What the shared parts of the engine need from this realm.
    Host.files = com;
    Host.configExtras = () => Key.WriteBindings();
    Host.recoverFromError = () => { ClientHost.RecoverFromError(); };
    Host.quit = () => { Sys.Quit(); };
    Cmd.files = com;
    GameModule.com = com;
    WorkerManager.services = { con: Con, com, urls: () => urls ?? undefined };
    PlatformWorker.onCrash = (error) => { Host.HandleCrash(error); };

    Cmd.Init();
    Cvar.Init();

    // the view cvars exist before the first thing that can ask for them; an in-thread server (?serverthread) takes
    // the roll of a player from them as well
    PitchDrift.Init();
    FirstPersonView.Init();
    Chase.Init();

    await com.Init();
    ClientHost.InitLocal();
    Key.Init();

    Con.Init({ clock: () => Host.realtime, developer: () => Boolean(Host.developer?.value) });
    ConsoleOverlay.Init();

    const { serverHost } = Host;

    if (serverHost !== null) {
      await GameModule.Init(serverHost.sv.engineAPI);
    } else {
      // The server lives in a worker and loads the game there, this thread needs the client side of it.
      await Promise.all([clientStaticState.serverController.init(), GameModule.Init(null)]);
    }

    Mod.Init({
      files: com,
      con: Con,
      loadRenderData: true,
      spriteImages: new SpriteImageDecoding(Con, () => ({
        maxTextureSize: GL.maxtexturesize,
        maxLayers: GL.maxArrayTextureLayers,
        maxBytes: rendererCvars.spriteMemory.value * 1048576,
      })),
      textures: { loadImage: (filename) => GLTexture.FromImageFile(filename, true) },
    });
    net.Init();
    Pmove.Init();
    serverHost?.sv.Init();

    S.Init();
    VID.Init();
    GL.Init();
    await Draw.Init();
    await R.Init();
    await M.Init();
    await SaveSlots.refresh();
    CL.Init();
    ScreenFrame.Init();
    CDAudio.Init();
    IN.Init();
    VoiceChat.Init();

    // Every cvar of this thread exists now, so the server's can be joined with them before the configuration runs.
    clientStaticState.serverController.attachConsole();

    Cmd.text = `exec better-quake.rc\n${Cmd.text}`;

    // Boot runs once, nothing else assigns this while it awaits the subsystems above.
    // eslint-disable-next-line require-atomic-updates
    Host.initialized = true;
    Sys.Print('========Host Initialized=========\n');

    eventBus.publish('host.ready');
  }

  /**
   * Stops the page's engine: writes the configuration and shuts the subsystems down.
   */
  static Shutdown(): void {
    if (Host.isdown) {
      Sys.Print('recursive shutdown\n');
      return;
    }

    eventBus.publish('host.shutting-down');
    Host.isdown = true;
    // what was typed after `quit` (a key's release, the rest of the line) never runs, and must not keep the configuration from being written
    Cmd.ClearBuffer();
    Host.WriteConfiguration();

    VoiceChat.Shutdown();
    S.Shutdown();
    CDAudio.Shutdown();
    net.Shutdown();
    IN.Shutdown();
    VID.Shutdown();
    GL.Shutdown();
    Pmove.Shutdown();
    Cmd.Shutdown();
    Cvar.Shutdown();
    eventBus.publish('host.shutdown');
  }

  /**
   * Runs one iteration of the page's main loop, and reports whatever goes wrong in it.
   */
  static async RunFrame(): Promise<void> {
    if (Host.crashing) {
      return;
    }

    try {
      await Host.BeginFrame(Sys.FloatTime());

      // the section must not span an await: the browser may draw a frame in between
      FrameProfiler.countHostFrame();
      FrameProfiler.begin('host');
      const ran = ClientHost.Frame(Host.frametime, Host.realtime);
      FrameProfiler.end();

      if (ran) {
        Host.framecount++;
      }
    } catch (error) {
      Host.HandleCrash(error as Error);
    }
  }

  /**
   * Registers the variables and commands of the page and hooks the client up to its local server.
   */
  static InitLocal(): void {
    ClientHost.InitCommands();
    Cmd.AddCommand('load', ClientHost.Loadgame_f);
    Cmd.AddCommand('save', ClientHost.Savegame_f);
    Cmd.AddCommand('viewmodel', ClientHost.Viewmodel_f);
    Cmd.AddCommand('viewframe', ClientHost.Viewframe_f);
    Cmd.AddCommand('viewnext', ClientHost.Viewnext_f);
    Cmd.AddCommand('viewprev', ClientHost.Viewprev_f);

    Host.serverHost?.InitCommands();
    Cmd.AddCommand('quit', ClientHost.Quit_f);
    Cmd.AddCommand('name', ClientHost.NameCommand);
    Cmd.AddCommand('color', ClientHost.ColorCommand);
    Host.InitCommands();

    Host.InitLocal(buildConfig?.commitHash ?? undefined);
    Host.serverHost?.InitLocal();

    clientStaticState.state = Def.clientConnectionState.disconnected;
    ClientHost.Init();
  }

  /** Shuts the local server down, wherever it runs. */
  static #ShutdownServer(): void {
    if (Host.serverHost !== null) {
      Host.serverHost.ShutdownServer();
      return;
    }

    clientStaticState.serverController.stop();
  }

  /**
   * What the page does after an error: the loading screen goes away, the local server stops and the player leaves the game.
   */
  static RecoverFromError(): void {
    ScreenFrame.EndLoadingPlaque();

    ClientHost.#ShutdownServer();

    CL.Disconnect();
    clientStaticState.demonum = -1;
  }

  /**
   * Ends the game the player is in: a demo loop goes on with the next demo, a demo ends quietly, and anything else
   * ends with a notice (`host.alert`).
   * @param message Why it ended.
   */
  static EndGame(message: string): void {
    Con.PrintSuccess(`Host.EndGame: ${message}\n`);

    if (clientStaticState.demonum !== -1) {
      CL.NextDemo();
      return;
    }

    // A demo ends with whatever disconnect its recording ended with, which is no news to the player watching it.
    const endedDemo = clientStaticState.demoplayback;

    CL.Disconnect();

    if (endedDemo) {
      return;
    }

    eventBus.publish('host.alert', { title: 'Host.EndGame', message, severity: 'info' });
  }

  /**
   * The `quit` command: asks for confirmation via game code's own quit dialog (see
   * docs/events.md#host), unless typed directly into an already-open console (a deliberate
   * enough action to skip the confirmation). Published as an event rather than calling into
   * the menu system directly, same reasoning as `host.alert` -- the engine has no opinion on
   * what a quit confirmation looks like, or whether one exists at all.
   */
  static Quit_f(this: void): void {
    if (!ConsoleOverlay.isOpen) {
      eventBus.publish('host.quit-requested');
      return;
    }

    ClientHost.ForceQuit();
  }

  /** Quits immediately, no confirmation — used once the player has already confirmed (e.g. the quit dialog's Yes). */
  static ForceQuit(): void {
    // leave the game first, as Quake does: the server hears it from the client, and the frame that ran `quit` reads no more from it
    CL.Disconnect();
    ClientHost.#ShutdownServer();

    com.Shutdown();
    Sys.Quit();
  }

  /**
   * `name` and `color` exist on both sides: typed into the local console they set the local
   * player's preference, sent by a client they change that client on the server. As long as both
   * run in one command table, this decides which one is meant.
   */
  static NameCommand = class NameConsoleCommand extends ConsoleCommand {
    override run(...names: string[]): void {
      if (this.client === null) {
        ClientHost.Name_f(this, ...names);
        return;
      }

      Host.serverHost?.name(this, ...names);
    }
  };

  static ColorCommand = class ColorConsoleCommand extends ConsoleCommand {
    override run(...argv: string[]): void {
      if (this.client === null) {
        ClientHost.Color_f(this, ...argv);
        return;
      }

      Host.serverHost?.color(this, ...argv);
    }
  };

  /**
   * Collects a savegame of the local game that is running: what the client knows right now and the server's half, which
   * arrives a moment later when the server runs in a worker.
   * @returns The state, or why this game cannot be saved.
   */
  static async CaptureGame(): Promise<{ readonly ok: true; readonly state: SavegameState } | { readonly ok: false; readonly reason: string }> {
    const { state } = clientStaticState.serverController;

    if (!state.active) {
      return { ok: false, reason: 'Not playing a local game.' };
    }

    if (clientRuntimeState.intermission !== intermissionMode.NONE) {
      return { ok: false, reason: 'Can\'t save in intermission.' };
    }

    if (state.maxclients !== 1) {
      return { ok: false, reason: 'Can\'t save multiplayer games.' };
    }

    const clientHalf = {
      comment: clientRuntimeState.levelname,
      clientdata: clientRuntimeState.gameAPI ? clientRuntimeState.gameAPI.saveGame() : null,
      particles: Particles.SerializeParticles(),
      clientEntities: clientRuntimeState.clientEntities.serialize(),
    };

    const result = await clientStaticState.serverController.saveState();

    if (!result.ok) {
      return { ok: false, reason: result.reason };
    }

    return { ok: true, state: { ...result.state, ...clientHalf } };
  }

  /**
   * Starts a local game from a savegame: the client lets go of the game it was in, the server takes its half and the
   * client resumes with the other once the server is up.
   * @param gamestate What `CaptureGame` returned or a savegame file held.
   * @param source Where the state came from, named in errors.
   */
  static async RestoreGame(gamestate: SavegameState, source: string): Promise<void> {
    CL.Disconnect();
    ScreenFrame.BeginLoadingPlaque();

    const { comment: _comment, clientdata, particles, clientEntities, ...serverHalf } = gamestate;

    try {
      await clientStaticState.serverController.restoreState(serverHalf, source);
    } catch (error) {
      CL.SetConnectingStep(null, null);
      throw error;
    }

    ClientLifecycle.resumeGame(clientdata, particles, clientEntities);
  }

  static Savegame_f = class SavegameConsoleCommand extends ConsoleCommand {
    override async run(savename?: string): Promise<void> {
      if (this.client !== null) {
        return;
      }

      if (savename === undefined) {
        Con.Print('Usage: save <savename>\n');
        return;
      }

      if (savename.includes('..')) {
        Con.PrintWarning('Relative pathnames are not allowed.\n');
        return;
      }

      const captured = await ClientHost.CaptureGame();

      if (!captured.ok) {
        Con.PrintWarning(`${captured.reason}\n`);
        return;
      }

      const filename = com.DefaultExtension(savename, '.json');

      Con.Print(`Saving game to ${filename}...\n`);

      if (await com.WriteTextFile(filename, JSON.stringify(captured.state))) {
        await SaveSlots.refresh();
        Con.PrintSuccess('done.\n');
        return;
      }

      Con.PrintError('ERROR: couldn\'t open.\n');
    }
  };

  static Loadgame_f = class LoadgameConsoleCommand extends ConsoleCommand {
    override async run(savename?: string): Promise<void> {
      if (this.client !== null) {
        return;
      }

      if (savename === undefined) {
        Con.Print('Usage: load <savename>\n');
        return;
      }

      if (savename.includes('..')) {
        Con.PrintWarning('Relative pathnames are not allowed.\n');
        return;
      }

      clientStaticState.demonum = -1;

      const filename = com.DefaultExtension(savename, '.json');

      Con.Print(`Loading game from ${filename}...\n`);

      const data = await com.LoadTextFile(filename);

      if (data === null) {
        Con.PrintError('ERROR: couldn\'t open.\n');
        return;
      }

      let gamestate: SavegameState;

      try {
        gamestate = JSON.parse(data) as SavegameState;
      } catch {
        throw new HostError(`Savegame ${filename} is corrupted or unreadable.`);
      }

      if (gamestate.version !== Def.gamestateVersion) {
        throw new HostError(`Savegame is version ${gamestate.version}, not ${Def.gamestateVersion}\n`);
      }

      await ClientHost.RestoreGame(gamestate, filename);
    }
  };

  /**
   * Reads the entity the `view*` commands act on, and says so when the map has none.
   * @returns The state of the entity, `null` when there is none.
   */
  static async #GetViewthing(): Promise<ViewthingState | null> {
    const viewthing = await clientStaticState.serverController.getViewthing();

    if (viewthing === null) {
      Con.Print('No viewthing on map\n');
    }

    return viewthing;
  }

  /**
   * Looks up the model of the viewthing among the models the client has.
   * @returns The alias model, `null` when the viewthing shows something else.
   */
  static #GetViewthingModel(viewthing: ViewthingState): AliasModel | null {
    const model = clientRuntimeState.model_precache[viewthing.modelindex >> 0];

    return model && model.type === ModelType.alias ? model as AliasModel : null;
  }

  static #PrintViewthingFrame(model: AliasModel, frame: number): void {
    const frameData = model.frames[frame];
    let frameName: string;

    if (frameData.group) {
      frameName = frameData.frames[0].name;
    } else {
      frameName = (frameData as Exclude<AliasModel['frames'][number], { group: true }>).name;
    }

    Con.Print(`frame ${frame}: ${frameName}\n`);
  }

  static async Viewmodel_f(this: void, model?: string): Promise<void> {
    if (model === undefined) {
      Con.Print('Usage: viewmodel <model>\n');
      return;
    }

    const viewthing = await ClientHost.#GetViewthing();

    if (viewthing === null) {
      return;
    }

    const loadedModel = await Mod.ForNameAsync(model, false, ModelScope.client);

    if (!loadedModel) {
      Con.Print(`Can't load ${model}\n`);
      return;
    }

    clientRuntimeState.model_precache[viewthing.modelindex] = loadedModel;
    await clientStaticState.serverController.setViewthingFrame(0);
  }

  static async Viewframe_f(this: void, frame?: string): Promise<void> {
    if (frame === undefined) {
      Con.Print('Usage: viewframe <frame>\n');
      return;
    }

    const viewthing = await ClientHost.#GetViewthing();

    if (viewthing === null) {
      return;
    }

    const model = ClientHost.#GetViewthingModel(viewthing);

    if (model === null) {
      return;
    }

    await clientStaticState.serverController.setViewthingFrame(Math.min(Q.atoi(frame), model.frames.length - 1));
  }

  static async Viewnext_f(this: void): Promise<void> {
    const viewthing = await ClientHost.#GetViewthing();

    if (viewthing === null) {
      return;
    }

    const model = ClientHost.#GetViewthingModel(viewthing);

    if (model === null) {
      return;
    }

    const nextFrame = Math.min((viewthing.frame >> 0) + 1, model.frames.length - 1);

    await clientStaticState.serverController.setViewthingFrame(nextFrame);
    ClientHost.#PrintViewthingFrame(model, nextFrame);
  }

  static async Viewprev_f(this: void): Promise<void> {
    const viewthing = await ClientHost.#GetViewthing();

    if (viewthing === null) {
      return;
    }

    const model = ClientHost.#GetViewthingModel(viewthing);

    if (model === null) {
      return;
    }

    const nextFrame = Math.max((viewthing.frame >> 0) - 1, 0);

    await clientStaticState.serverController.setViewthingFrame(nextFrame);
    ClientHost.#PrintViewthingFrame(model, nextFrame);
  }

  /**
   * Whether the page is in a background tab, where the browser throttles its timers.
   * @returns True when the player cannot see the page.
   */
  static isPageHidden(): boolean {
    return (globalThis as { document?: { hidden?: boolean } }).document?.hidden === true;
  }

  /**
   * Runs one client frame: network in, input, the local server's turn, prediction, drawing, sound.
   * @param frametime Seconds since the last frame.
   * @param realtime Wall-clock seconds.
   * @returns False while the client is still connecting and no full frame ran.
   */
  static Frame(frametime: number, realtime: number): boolean {
    if (clientStaticState.state === Def.clientConnectionState.connecting) {
      CL.CheckConnectingState();
      ScreenFrame.Update();
      return false;
    }

    FrameProfiler.begin('commands');
    Cmd.Execute();
    FrameProfiler.end();

    if (Host.isdown) {
      // a command quit, and the subsystems the rest of the frame uses are gone
      return false;
    }

    if (clientStaticState.state === Def.clientConnectionState.connected) {
      FrameProfiler.begin('read messages');
      CL.ReadFromServer();
      FrameProfiler.end();
    }

    FrameProfiler.begin('voice');
    VoiceChat.Update();
    FrameProfiler.end();

    const profiling = Host.speeds !== null && Host.speeds.value !== 0;

    if (profiling) {
      console.profile('CL.ClientFrame');
    }

    FrameProfiler.begin('client frame');
    CL.ClientFrame();
    FrameProfiler.end();

    if (profiling) {
      console.profileEnd('CL.ClientFrame');
    }

    FrameProfiler.begin('send command');
    CL.SendCmd();
    FrameProfiler.end();

    // The server takes its turn right after the client sent its command, like a remote one would.
    // A hidden page only gets throttled timers, a single player world would crawl, so it waits for the player to come back.
    clientStaticState.serverController.setSimulationAllowed(M.AllowsSimulation() && !ClientHost.isPageHidden());
    FrameProfiler.begin('local server');
    clientStaticState.serverController.runLocalFrame(frametime, realtime);
    FrameProfiler.end();

    FrameProfiler.begin('prediction');

    // Collect what the player can run into.
    CL.SetUpPlayerPrediction();

    if (profiling) {
      console.profile('CL.PredictMove');
    }

    // Do client-side motion prediction.
    CL.PredictMove();

    if (profiling) {
      console.profileEnd('CL.PredictMove');
    }

    FrameProfiler.end();

    // Build a refresh entity list.
    FrameProfiler.begin('entity list');
    clientRuntimeState.clientEntities.emit();
    FrameProfiler.end();

    FrameProfiler.begin('screen update');
    ScreenFrame.Update();
    FrameProfiler.end();

    if (profiling) {
      console.profile('S.Update');
    }

    FrameProfiler.begin('sound');

    if (clientStaticState.signon === 4) {
      S.Update(Camera.refdef.vieworg, Camera.vpn, Camera.vright, Camera.vup, Visibility.viewContents <= content.CONTENT_WATER);
    } else {
      S.Update(Vector.origin, Vector.origin, Vector.origin, Vector.origin, false);
    }

    FrameProfiler.end();

    FrameProfiler.begin('cd audio');
    CDAudio.Update();
    FrameProfiler.end();

    if (profiling) {
      console.profileEnd('S.Update');
    }

    return true;
  }

  /**
   * Sends a console command to the server this client is connected to, in behalf of the player.
   * @param command The command that asked to be forwarded, `cmd` itself or one that forwards itself.
   * @returns True, the command is taken care of.
   */
  static ForwardToServer(command: ConsoleCommand): boolean {
    console.assert(command.client === null, 'must be executed locally');

    const argv = [...command.argv];
    let name = command.command;

    if (name !== null && name.toLowerCase() === 'cmd') {
      name = argv.shift() ?? null;
    }

    if (name === null) {
      Con.Print('Usage: cmd <command> <args>\n');
      return true;
    }

    if (clientStaticState.state !== Def.clientConnectionState.connected) {
      Con.Print(`Can't "${name}", not connected\n`);
      return true;
    }

    if (clientStaticState.demoplayback) {
      return true;
    }

    // send command to the server in behalf of the client
    clientStaticState.message.writeByte(Protocol.clc.stringcmd);
    clientStaticState.message.writeString(command.args ?? '');

    return true;
  }

  static Map_f = class MapConsoleCommand extends ConsoleCommand {
    override run(mapname?: string, ...spawnparms: string[]): void {
      if (mapname === undefined) {
        Con.Print('Usage: map <map>\n');
        return;
      }

      if (this.client !== null) {
        return;
      }

      clientStaticState.demonum = -1;
      CL.Disconnect();
      clientStaticState.serverController.stop();

      Key.destination = KeyDestination.game;
      ScreenFrame.BeginLoadingPlaque();
      CL.SetConnectingStep(1, 'Spawning server');
      clientStaticState.spawnparms = spawnparms.join(' ');

      Host.ScheduleForNextFrame(async () => {
        if (!await clientStaticState.serverController.start(mapname)) {
          throw new HostError(`Could not spawn server with map ${mapname}`);
        }

        CL.SetConnectingStep(null, null);
        CL.Connect('local');
      });
    }
  };

  static Changelevel_f(this: void, mapname?: string): void {
    if (mapname === undefined) {
      Con.Print('Usage: changelevel <levelname>\n');
      return;
    }

    if (!clientStaticState.serverController.state.active || clientStaticState.demoplayback) {
      Con.Print('Only the server may changelevel\n');
      return;
    }

    clientStaticState.serverController.announceChangelevel(mapname);

    // This hack allows us to show the loading plaque while resetting the client renderer.
    clientStaticState.changelevel = true;
    clientStaticState.signon = 0;

    Host.ScheduleForNextFrame(async () => {
      if (!await clientStaticState.serverController.changelevel(mapname)) {
        throw new HostError(`Could not spawn server for changelevel to ${mapname}`);
      }

      CL.SetConnectingStep(null, null);
    });
  }

  /**
   * Carries out what the game on a server in another realm asked for: that server cannot reset this
   * client, so a level change or restart arrives here and runs as the matching console command. A
   * request that arrives after the page stopped that server is dropped.
   * @param request What the server asked for.
   */
  static HandleSessionRequest(request: SessionRequest): void {
    // a request that crossed with the page stopping that server (its last player left, `quit`) is about a game that is over
    if (!clientStaticState.serverController.state.active) {
      return;
    }

    switch (request.kind) {
      case 'changelevel':
        // Asked twice before the first one ran (e.g. two triggers in one frame), the level changes once.
        if (!clientStaticState.changelevel) {
          ClientHost.Changelevel_f(request.mapname);
        }
        break;

      case 'restart':
        void Cmd.ExecuteString('restart');
        break;

      default:
        break;
    }
  }

  static Restart_f = class RestartConsoleCommand extends ConsoleCommand {
    override run(): void {
      const { state } = clientStaticState.serverController;

      if (state.active && !clientStaticState.demoplayback && this.client === null) {
        void Cmd.ExecuteString(`map ${state.mapname}`);
      }
    }
  };

  static Reconnect_f(this: void): void {
    Con.PrintWarning('NOT IMPLEMENTED: reconnect\n'); // TODO: reimplement reconnect here
  }

  static Connect_f(this: void, address?: string): void {
    if (address === undefined) {
      Con.Print('Usage: connect <address>\n');
      Con.Print(' - <address> can be "self", connecting to the current domain name\n');
      return;
    }

    clientStaticState.demonum = -1;

    if (clientStaticState.demoplayback) {
      CL.Disconnect();
    }

    if (address === 'self') {
      const url = new URL(location.href);
      const path = !url.pathname.endsWith('/') ? `${url.pathname}/` : url.pathname;
      CL.Connect(`${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}${path}api/`);
    } else {
      CL.Connect(address);
    }

    clientStaticState.signon = 0;
  }

  /**
   * The local console's half of `name`: remember the name and tell the server it is connected to.
   * The server's half is `ServerHost.name`.
   * @param command The command as it was typed.
   * @param names What follows `name`.
   */
  static Name_f(command: ConsoleCommand, ...names: string[]): void { // signon 2, step 1
    Con.DPrint(`ClientHost.Name_f: ${command.client}\n`);

    if (names.length < 1) {
      Con.Print(`"name" is "${clientCvars.name.string}"\n`);
      return;
    }

    Cvar.Set('_cl_name', names.join(' ').trim().substring(0, 15));

    if (clientStaticState.state === Def.clientConnectionState.connected) {
      command.forward();
    }
  }

  /**
   * The local console's half of `color`: remember the colors and tell the server it is connected
   * to. The server's half is `ServerHost.color`.
   * @param command The command as it was typed.
   * @param argv What follows `color`.
   */
  static Color_f(command: ConsoleCommand, ...argv: string[]): void { // signon 2, step 2
    Con.DPrint(`ClientHost.Color_f: ${command.client}\n`);

    if (argv.length === 0) {
      Con.Print(`"color" is "${clientCvars.color.value >> 4} ${clientCvars.color.value & 15}"\ncolor <0-13> [0-13]\n`);
      return;
    }

    const { top, bottom } = PlayerColors.parse(argv);
    Cvar.Set('_cl_color', PlayerColors.pack(top, bottom));

    if (clientStaticState.state === Def.clientConnectionState.connected) {
      command.forward();
    }
  }

  static InitCommands(): void {
    Cmd.AddCommand('map', ClientHost.Map_f);
    Cmd.AddCommand('restart', ClientHost.Restart_f);
    Cmd.AddCommand('changelevel', ClientHost.Changelevel_f);
    Cmd.AddCommand('connect', ClientHost.Connect_f);
    Cmd.AddCommand('reconnect', ClientHost.Reconnect_f);
  }
}
