import type { BaseClientEdictHandler } from './ClientEdict.ts';
import type { ClientEngineAPI as ClientEngineApiValue } from '../engine/client/ClientEngineAPI.ts';
import type { CommonEngineAPI as CommonEngineApiValue } from '../engine/common/CommonEngineAPI.ts';
import type { ServerEngineAPI as ServerEngineApiValue } from '../engine/server/ServerEngineAPI.ts';
import type { ClientEdict as ClientEdictValue } from '../engine/client/ClientEntities.ts';
import type { ServerEdict as ServerEdictValue } from '../engine/server/Edict.ts';
import type { BitmapFont as BitmapFontValue } from '../engine/client/BitmapFont.ts';
import type { GLTexture as GLTextureValue } from '../engine/client/GL.ts';
import type { SpritePlayback as SpritePlaybackValue } from '../engine/client/renderer/sprite/SpritePlayback.ts';
import type { Action as ActionValue, ColorPicker as ColorPickerValue, KeyBindItem as KeyBindItemValue, MenuItem as MenuItemValue, SaveSlotItem as SaveSlotItemValue, Textbox as TextboxValue } from '../engine/client/menu/MenuItem.ts';
import type { DialogPage as DialogPageValue, ListPage as ListPageValue, MenuPage as MenuPageValue } from '../engine/client/menu/MenuPage.ts';
import type { BackButtonAnchor as BackButtonAnchorValue } from '../engine/client/menu/MenuPage.ts';
import type { MenuViewport as MenuViewportValue, MenuViewportCorner as MenuViewportCornerValue } from '../engine/client/menu/MenuViewport.ts';
import type { MenuPic as MenuPicValue } from '../engine/client/Menu.ts';
import type { SFX as SFXValue } from '../engine/client/Sound.ts';
import type CvarValue from '../engine/common/Cvar.ts';
import type Vector from './Vector.ts';
import type { ServerEntity } from './ServerEntity.ts';
import type { gameCapabilities, voiceReach } from './Defs.ts';
import type { PmoveConfiguration as PmoveConfigurationValue, PmoveQuake2Configuration as PmoveQuake2ConfigurationValue } from '../shared/Pmove.ts';
import type { BaseModel } from '../engine/common/model/BaseModel.ts';
import type { StartGameInterface } from '../engine/client/ClientLifecycle.ts';
import type { DiscoveredSession as DiscoveredSessionValue, SessionDiscoveryStatus as SessionDiscoveryStatusValue } from '../engine/client/menu/SessionDiscovery.ts';

export type { StartGameInterface } from '../engine/client/ClientLifecycle.ts';
export type { ClientGameEventMap, ServerGameEventMap, TypedEventBus } from '../engine/common/EventBus.ts';

export type DiscoveredSession = DiscoveredSessionValue;
export type SessionDiscoveryStatus = SessionDiscoveryStatusValue;

export type ClientEngineAPI = Readonly<ClientEngineApiValue>;
export type ServerEngineAPI = Readonly<ServerEngineApiValue>;
export type CommonEngineAPI = Readonly<CommonEngineApiValue>;
export type ClientEdict = Readonly<ClientEdictValue>;
export type ServerEdict = Readonly<ServerEdictValue>;
/** What the engine expects of a game's server entity (`ServerEdict.entity`); declared in its own file. */
export type { NavigationTeleport, ServerEntity } from './ServerEntity.ts';

export type GLTexture = GLTextureValue;
export type SpritePlayback = SpritePlaybackValue;
export type { DrawSpriteOptions } from '../engine/client/Draw.ts';
export type { DrawModelOptions } from '../engine/client/renderer/scene/ModelPreview.ts';
export type { LoadSpriteOptions } from '../engine/client/renderer/sprite/SpriteAssets.ts';
export type { VoiceMicrophone } from '../engine/client/voice/VoiceChat.ts';
export type BitmapFont = BitmapFontValue;
export type Cvar = Readonly<CvarValue>;
export type { CvarOptions } from '../engine/common/Cvar.ts';

// Menu widgets are mutable-by-design (game code configures labels/items directly), so these
// are plain aliases rather than Readonly wrappers.
export type MenuPage = MenuPageValue;
export type DialogPage = DialogPageValue;
export type ListPage = ListPageValue;
export type MenuItem = MenuItemValue;
export type Action = ActionValue;
export type Textbox = TextboxValue;
export type ColorPicker = ColorPickerValue;
export type SaveSlotItem = SaveSlotItemValue;
export type KeyBindItem = KeyBindItemValue;
export type MenuPic = MenuPicValue;
export type BackButtonAnchor = BackButtonAnchorValue;
export type MenuViewport = MenuViewportValue;
export type MenuViewportCorner = MenuViewportCornerValue;

export type PmoveConfiguration = Readonly<PmoveConfigurationValue>;
export type PmoveQuake2Configuration = Readonly<PmoveQuake2ConfigurationValue>;

export interface SerializableObject {
  [key: string]: SerializableType;
}
export type SerializableType = string | number | boolean | Vector | ServerEdict | SerializableObject | SerializableType[] | null;
export type ClientSerializableType = string | number | boolean | Vector | ClientEdict | ClientSerializableType[] | null;
export type ClientEventValue = ClientSerializableType | object;

export type ClientdataMap = Record<string, ClientSerializableType>;

export interface ServerEntityReference {
  readonly edict?: ServerEdict | null;
  readonly edictId?: number | null;
}

export type EdictValueType = string | number | boolean | Vector | ServerEdict | ServerEntityReference | null;
export type EdictData = Record<string, EdictValueType>;

export type SFX = Readonly<SFXValue>;

/**
 * What the engine draws as the first-person weapon model. The engine only reads it.
 */
export interface ViewmodelConfig {
  readonly visible: boolean;

  /** The model to draw. `null` while the game has none, in which case nothing is drawn. */
  readonly model: BaseModel | null;

  /** The frame a model without sequences shows, and the one a sequenced model shows while `sequence` is -1 or missing. */
  readonly frame: number;

  /**
   * The sequence of a skeletal model, -1 or missing to follow `frame` instead. Selecting another one restarts the
   * animation, like `ClientEdict.sequence`.
   */
  readonly sequence?: number;

  /**
   * The client time at which the sequence started. Missing or `null` leaves it to the engine, which stamps its clock
   * when the model or the sequence changes. A game that wants a sequence to restart on its own sets it to the time of
   * the event (a shot) and keeps it there until the next one.
   */
  readonly animtime?: number | null;

  /** Playback speed multiplier of the sequence, 1 when missing. */
  readonly framerate?: number;
}

export type ViewportDimensions = {
  width: number;
  height: number;
};

export type RefDef = {
  vrect: ViewportDimensions;
  vieworg: Vector;
  viewangles: Vector;
};

export interface ParsedQC {
  cd: string;
  origin: Vector;
  base: string | null;
  skin: string | null;
  frames: string[];
  animations: Record<string, number[]>;
  scale: number;
}

export type ViewportResizeEvent = ViewportDimensions;

export type ClientDamageEvent = {
  damageReceived: number;
  armorLost: number;
  attackOrigin: Vector;
};

export type HostAlertSeverity = 'info' | 'error';

/**
 * Payload for the `host.alert` event, published by `ClientHost.EndGame` (`info`: the server
 * dropped the player; not at the end of a demo) and `Host.HandleCrash` recovering from a `HostError` (`error`) instead of calling
 * into the menu system directly -- game code decides independently whether/how to present it
 * (see docs/events.md#host).
 */
export interface HostAlertEvent {
  readonly title: string;
  readonly message: string;
  readonly severity: HostAlertSeverity;
}

/**
 * What a first-person view is calculated from, for a client game that calculates its own (`calcView`). The vectors
 * are the engine's and valid for the call only; read them, and copy what is kept.
 */
export interface ViewInput {
  /** Where the player is. */
  readonly origin: Vector;

  /** The angles of the player entity, which are not the view's: they face where the model faces. */
  readonly angles: Vector;

  /** How fast the player moves. */
  readonly velocity: Vector;

  /** Where the player looks, from the input and the prediction. Prediction reads it, so a game does not write it back. */
  readonly viewangles: Vector;

  /** The kick the server gave the view, which is added to the angles last. */
  readonly punchangle: Vector;

  /** Height of the eye above the origin. */
  readonly viewheight: number;

  /** Whether the player stands on something. */
  readonly onground: boolean;

  /** Client time in seconds. */
  readonly time: number;

  /** Seconds since the last frame. */
  readonly frametime: number;

  /** The `viewsize` variable. */
  readonly viewsize: number;
}

/**
 * Where a first-person view puts the eye and the weapon. A `calcView` writes every member, in place.
 */
export interface ViewResult {
  /** The eye. */
  readonly vieworg: Vector;

  /** Where the eye looks, with the punch angle already in it. */
  readonly viewangles: Vector;

  /** Where the weapon model is. */
  readonly weaponOrigin: Vector;

  /** The angles of the weapon model. */
  readonly weaponAngles: Vector;
}

export type PostProcessColorGradeDescriptor = {
  readonly saturation?: number;
  readonly contrast?: number;
  readonly exposure?: number;
  readonly tintColor?: Vector;
  readonly tintStrength?: number;
  readonly pulseStrength?: number;
  readonly pulsePeriod?: number;
};

export type PostProcessBlurDescriptor = {
  readonly radius?: number;
};

/**
 * A tint over the whole view. Entries of this effect that follow each other are mixed into one tint, in the
 * order they are applied, as Quake mixes its color shifts: each is laid over the result of the ones before.
 */
export type PostProcessColorShiftDescriptor = {
  /** Red, green and blue, each 0 to 1. Black when left out. */
  readonly color?: ArrayLike<number>;

  /** How much the color covers the view, 0 to 1. Nothing when left out. */
  readonly alpha?: number;
};

/**
 * Where in the frame an entry is applied. `scene` is before the renderer's own effects (bloom, warp), so they see
 * the result; `final` is after them, over everything and under the HUD. Each effect has a default.
 */
export type PostProcessStage = 'scene' | 'final';

/**
 * The shape of a pulse over time, in seconds: it fades in from nothing, holds, fades out and is gone. Parts that
 * are left out are zero.
 */
export interface PostProcessTiming {
  readonly fadeIn?: number;
  readonly hold?: number;
  readonly fadeOut?: number;
}

/**
 * Whether a pulse sits below or above the entries of the stack it shares a channel with.
 */
export type PostProcessPlacement = 'below' | 'above';

/**
 * What every entry of the stack and every pulse carries besides its effect and settings.
 */
export interface PostProcessEntryOptions {
  /**
   * Names the entry. A new stack keeps the entries it shares a key with (an effect id without a key matches the
   * n-th entry of that id) and fades them from their old settings to the new ones. For a pulse, a pulse that is
   * already running under the same key restarts instead of a second one stacking up.
   */
  readonly key?: string;

  /**
   * Where in the frame the entry is applied, `scene` unless the effect says otherwise.
   */
  readonly stage?: PostProcessStage;
}

export type PostProcessEffectDescriptor =
  | ({ readonly id: 'color-grade'; readonly settings: PostProcessColorGradeDescriptor } & PostProcessEntryOptions)
  | ({ readonly id: 'blur'; readonly settings: PostProcessBlurDescriptor } & PostProcessEntryOptions)
  | ({ readonly id: 'color-shift'; readonly settings: PostProcessColorShiftDescriptor } & PostProcessEntryOptions);

export type PostProcessStack = readonly PostProcessEffectDescriptor[];

/**
 * An entry that lives for a while and then removes itself, see `PostProcess.pulse`.
 */
export type PostProcessPulseDescriptor = PostProcessEffectDescriptor & {
  readonly timing: PostProcessTiming;
  readonly placement?: PostProcessPlacement;
};

/**
 * What `PostProcess.setStack` can be asked besides the stack.
 */
export interface PostProcessStackOptions {
  /**
   * The channel the stack belongs to. Channels are composed in the order they were first used and replaced and
   * cleared on their own, so two parts of a game do not have to know about each other. `'default'` when left out.
   */
  readonly channel?: string;

  /**
   * Seconds to cross-fade from the channel's previous stack to this one: new entries fade in from nothing, entries
   * that are gone fade out, entries that stay move to their new settings. Instant when left out.
   */
  readonly fade?: number;
}

/**
 * What `PostProcess.pulse` can be asked besides the entry.
 */
export interface PostProcessPulseOptions {
  /**
   * The channel whose entries the pulse is composed with. `'default'` when left out.
   */
  readonly channel?: string;
}

/**
 * How far connecting to a game or loading its map has come.
 */
export interface LoadingProgress {
  /** From 0 to 100. */
  readonly percentage: number;
  /** What is being done, for the player to read. */
  readonly message: string;
}

/**
 * Everything the engine calls, reads, or writes on a running client-side game instance.
 *
 * The engine constructs a new instance through `ClientGameConstructor` every time the server
 * announces a map (when connecting and on every changelevel) and calls `shutdown` when the client
 * disconnects. A changelevel replaces the instance without calling `shutdown` on the old one. A
 * game's client API class declares `implements ClientGameInterface` and its `main.ts` asserts
 * `satisfies GameModuleInterface`, so a change on either side of this boundary is a compile error
 * instead of a runtime surprise. Members that are not listed here are internal to the game.
 */
export interface ClientGameInterface {
  /**
   * The player's replicated state. The engine writes the values the server sends straight into
   * this object and raises an error if it is `null` when such an update arrives, so a game sets
   * it up in its constructor.
   */
  readonly clientdata: ClientdataMap | null;

  /**
   * The first-person weapon model to draw. The engine only reads it; `null` draws nothing.
   */
  readonly viewmodel: ViewmodelConfig | null;

  /**
   * Called once per map, after the map's models and sounds finished loading and the renderer was
   * prepared for it (when connecting and after every changelevel). When a savegame is being
   * restored, `loadGame` follows.
   */
  init(): void;

  /**
   * Called when the client disconnects from the server, right before the engine drops its
   * reference to this instance. Not called on a changelevel: the engine replaces the instance with
   * a new one. Called only after `init()`: a client that leaves while the map still loads drops
   * the instance without either, so this may rely on what `init()` set up.
   *
   * The order on a disconnect is: `shutdown()`, then `client.disconnected` is published, then the
   * map's `eventBus` listeners are released. A game that unsubscribes in `shutdown()` therefore
   * does not hear `client.disconnected`; one that leaves its listeners to the engine does.
   */
  shutdown(): void;

  /**
   * Called once per client frame after the connection is fully established, before the client
   * entities think.
   */
  startFrame(): void;

  /**
   * Called every frame the HUD is drawn. Skipped while the `nohud` cvar is set.
   */
  draw(): void;

  /**
   * Called every frame the HUD is drawn, right after `draw()`, and also while the `nohud` cvar is set. For what the
   * player has to see whatever the HUD shows, such as the pause sign. Leave it out when there is none.
   */
  drawOverlay?(): void;

  /**
   * Called when a savegame is written. The returned string is stored next to the server state.
   */
  saveGame(): string;

  /**
   * Restores what `saveGame` produced. Called right after `init` when a savegame is being restored.
   */
  loadGame(data: string): void;

  /**
   * Called for every client event the server sends to this player.
   * @param code The event code, as defined by the game.
   */
  handleClientEvent(code: number, ...args: ClientEventValue[]): void;

  /**
   * Called each frame after the engine calculated the view, so the game can adjust it before it is
   * rendered.
   */
  updateRefDef(refdef: RefDef): void;

  /**
   * How many pixels at the bottom of the screen the game's HUD keeps for itself at a view size, so that the
   * 3D view is drawn above them (a status bar). Asked whenever the view rectangle is calculated, and not during
   * an intermission, which uses the whole screen. Leave it out to get the whole height of the screen.
   * @param viewsize The value of the `viewsize` variable, 30 to 120.
   * @returns Pixels, 0 or more.
   */
  hudReservedHeight?(viewsize: number): number;

  /**
   * Calculates the first-person view of a frame, in place of the engine's (bob, roll into a strafe, damage kick,
   * idle sway, smoothing of steps). The engine does the pitch drift before, and after it: the model and frame of
   * the weapon, `updateRefDef`, and the chase camera. `ClientEngineAPI.View.CalculateDefault` is the engine's own
   * calculation, for a game that wants it and adjusts the result. Leave it out to get the engine's.
   * @param input What the view is calculated from.
   * @param result Where the eye and the weapon go. Write every member.
   */
  calcView?(input: ViewInput, result: ViewResult): void;
}

/**
 * The static side of a game's client API class: how the engine creates and initializes it.
 */
export interface ClientGameConstructor {
  /**
   * Creates the game instance for one map of a server connection. The engine calls it while
   * handling the server's serverdata message (when connecting and on every changelevel), after
   * `IsServerCompatible` accepted the server.
   */
  new (engineAPI: ClientEngineAPI): ClientGameInterface;

  /**
   * One-time module initialization, called once when the game module is loaded on the client
   * (e.g. to register menu pages).
   */
  Init(engineAPI: ClientEngineAPI): void;

  /**
   * Counterpart of `Init`. Reserved: the engine has no module-unload path yet and does not call it.
   */
  Shutdown(engineAPI: ClientEngineAPI): void;

  /**
   * Lets the game replace the engine's default way of starting a game. Called once, right after
   * `Init`.
   * @returns The game's start behavior, or `null` to keep the engine default.
   */
  GetStartGameInterface(engineAPI: ClientEngineAPI): StartGameInterface | null;

  /**
   * Called when a client entity is assigned a classname, to let the game attach client-side
   * behavior to it.
   * @returns The handler class for that classname, or `null` when the game has none.
   */
  GetClientEdictHandler(classname: string): typeof BaseClientEdictHandler | null;

  /**
   * Decides whether this client can play on a server running the given game version. Called before
   * the game instance is created.
   * @param version The server's game version as [major, minor, patch].
   */
  IsServerCompatible(version: number[]): boolean;

  /**
   * Draws the loading screen. Called every frame while the client is connecting or changing level, right after the
   * engine cleared the screen to black. It is static because it starts before there is a game instance: the server is
   * still being started or has not answered yet. The page of the menu the player came from may still be open, so
   * `Menu.ToScreenPosition` and `Menu.viewportScale` say nothing here. Leave it out to get the engine's plain one.
   * @param progress How far it is, `null` while a level change has not started to load.
   * @returns True when the progress is on the screen, false to have the engine draw its own on top.
   */
  DrawLoading?(engineAPI: ClientEngineAPI, progress: LoadingProgress | null): boolean;
}

export interface PlayerEntitySpawnParamsDynamic {
  saveSpawnParameters(): string;
  restoreSpawnParameters(data: string): void;
}

/**
 * Describes one server setting. Game-side helper shape: games return it from their own static
 * helpers, the engine does not call them.
 */
export interface ServerInfoField {
  name: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'maplist' | 'enum';
  enumValues?: Record<string, string | number>;
}

export type SerializedPrimitive = string | number | boolean | null;
export type SerializedSkipped = ['X'];
export type SerializedInfinity = ['I', number];
export type SerializedPrimitiveValue = ['P', SerializedPrimitive];
export type SerializedFunction = ['F', string];
export type SerializedArray = ['A', SerializedValue[]];
export type SerializedEdictReference = ['E', number | null];
export type SerializedObject = ['S', SerializedData];
export type SerializedVector = ['V', ...number[]];
export type SerializedValue = SerializedSkipped | SerializedInfinity | SerializedPrimitiveValue | SerializedFunction | SerializedArray | SerializedEdictReference | SerializedObject | SerializedVector;
export type SerializedData = Record<string, SerializedValue>;

interface SerializableEntityCandidate {
  readonly classname?: unknown;
  readonly serialize?: unknown;
  readonly deserialize?: unknown;
}

export abstract class SerializableEntity {
  static [Symbol.hasInstance](value: unknown): boolean {
    if (value === null || typeof value !== 'object') {
      return false;
    }

    const candidate = value as SerializableEntityCandidate;

    return typeof candidate.classname === 'string'
      && typeof candidate.serialize === 'function'
      && typeof candidate.deserialize === 'function';
  }

  abstract classname: string;
  abstract serialize(): SerializedData;
  abstract deserialize(data: SerializedData): void;
}

/**
 * Everything the engine calls, reads, or writes on a running server-side game instance.
 *
 * The engine constructs one instance per map load through `ServerGameConstructor`. A game's server
 * API class declares `implements ServerGameInterface` and its `main.ts` asserts
 * `satisfies GameModuleInterface`, so a change on either side of this boundary is a compile error
 * instead of a runtime surprise. Members that are not listed here are internal to the game.
 */
export interface ServerGameInterface {
  /**
   * Server time in seconds. The engine writes it right before every call into the game: the
   * current server time for touches and player callbacks, and the scheduled time when an entity's
   * think runs (between the current server time and the end of the current frame). Game code
   * should treat it as read-only.
   */
  time: number;

  /**
   * Duration of the current server frame in seconds. The engine writes it once per frame.
   */
  frametime: number;

  /**
   * While non-zero, the engine re-links every entity each frame so stationary triggers re-check
   * their contacts (e.g. telefrag triggers). The game sets it (typically to 2), the engine
   * decrements it once per frame.
   */
  force_retouch: number;

  /**
   * Game-defined bit field of progress that survives level changes (the classic Quake use is the
   * collected episode runes). The engine passes it to `init` on every map load and reads it back
   * at changelevel to carry it into the next map. The game owns and mutates it.
   */
  readonly serverflags: number;

  /**
   * Called once per map load, after the engine prepared the player entities and client fields and
   * before the worldspawn entity is spawned.
   * @param mapname The map being loaded.
   * @param serverflags The value carried over from the previous map.
   */
  init(mapname: string, serverflags: number): void;

  /**
   * Called when the server shuts down (quitting, the `map` command, leaving a listen server, a
   * failed map load, ...), right before the engine drops its reference to this instance. A
   * changelevel does not call it: the engine replaces the instance with a new one for the next map.
   * @param isCrashShutdown True for an emergency shutdown, in which case the engine also skips
   *   `ClientDisconnect` for the connected clients. No engine path raises it today.
   */
  shutdown(isCrashShutdown: boolean): void;

  /**
   * Called at the start of every simulated server frame, after `time` was written and before any
   * entity is processed.
   */
  startFrame(): void;

  /**
   * Called before the engine runs the movement physics of a connected client.
   */
  PlayerPreThink(clientEdict: ServerEdict): void;

  /**
   * Called after the engine ran the movement physics and touch handling of a connected client.
   */
  PlayerPostThink(clientEdict: ServerEdict): void;

  /**
   * Called when a client spawns into a freshly started map, right before `PutClientInServer`.
   * Not called while a savegame is being restored.
   */
  ClientConnect(clientEdict: ServerEdict): void;

  /**
   * Called when a spawned client is removed while the engine can still talk to it: it
   * disconnected, was kicked, or the server shut down. Not called for a client the engine drops
   * because its connection failed, nor for a client that never finished spawning.
   */
  ClientDisconnect(clientEdict: ServerEdict): void;

  /**
   * Called when a client issues the `kill` command.
   */
  ClientKill(clientEdict: ServerEdict): void;

  /**
   * Optional. Called when a player's client sends a command that is none of the engine's, which a game does with
   * `ClientEngineAPI.SendCommand`. It arrives when the server reads its messages, before the player moves in this frame,
   * and also while the game is paused. A player can send anything: check the arguments.
   * @returns False when the game does not know the command; the engine notes that in the console then.
   */
  ClientCommand?(clientEdict: ServerEdict, name: string, args: readonly string[]): boolean;

  /**
   * Called right after `ClientConnect` to place the player into the world. Not called while a
   * savegame is being restored.
   */
  PutClientInServer(clientEdict: ServerEdict): void;

  /**
   * Optional. Called when a client finished loading and enters the game (the `begin` command).
   */
  ClientBegin?(clientEdict: ServerEdict): void;

  /**
   * Optional. Whether the `give` cheat may spawn an entity of this class in front of a player. Without it `give` gives
   * nothing.
   */
  canGive?(classname: string): boolean;

  /**
   * Optional. Whether the `ent_create` cheat may place entities of this class around a player, many at once (to measure
   * a crowd, for example). Without it `ent_create` creates nothing.
   */
  canSpawn?(classname: string): boolean;

  /**
   * Optional. Whether the game is played in teams right now, asked by `say_team` for every message: only then is team
   * chat kept to the sender's teammates (`areTeammates`). Without it, or while it answers false, `say_team` reaches
   * everybody.
   */
  usesTeams?(): boolean;

  /**
   * Optional. Whether two entities play on the same team: `aim` does not pick a teammate as its target, and `say_team`
   * reaches only the sender and their teammates while the game is played in teams (`usesTeams`). Without it nobody is
   * a teammate, so `aim` takes every target and `say_team` reaches everybody.
   */
  areTeammates?(first: ServerEdict, second: ServerEdict): boolean;

  /**
   * Optional. How a player's voice reaches another player, asked for every pair of spawned players in each server frame
   * in which the first one talks, so a change in the middle of a sentence takes effect there. The server sends nothing
   * to a listener it answers `voiceReach.none` for. Without it `hostReach` applies. It is not asked about a player and
   * themselves (`sv_voip_echo`), nor while the host has switched voice chat off (`sv_voip 0`).
   * @param speaker The player who talks.
   * @param listener Another player.
   * @param hostReach What the host has set (`sv_voip_proximity`), `voiceReach.proximity` or `voiceReach.global`. A game
   * that leaves the choice to the host returns it, one that forces its own ignores it.
   */
  getVoiceReach?(speaker: ServerEdict, listener: ServerEdict, hostReach: voiceReach): voiceReach;

  /**
   * Maps an entity classname to the field names the engine replicates to clients for that class.
   */
  getClientEntityFields(): Record<string, string[]>;

  /**
   * First half of entity creation: creates a game entity of the given class for the edict (or reuses the one it holds
   * when that is of the same class) and applies the initial data. The engine attaches the returned entity to the edict
   * (`edict.entity`) once this returns, so nothing here may call the edict's methods that work on its entity
   * (`setOrigin`, `setModel`, `setSize`, linking).
   * @returns The entity, or `null` when the class is unknown or must not exist in the current game mode.
   */
  prepareEntity(edict: ServerEdict, classname: string, initialData?: EdictData): ServerEntity | null;

  /**
   * Second half of entity creation: runs the spawn logic of an entity set up by `prepareEntity`.
   */
  spawnPreparedEntity(edict: ServerEdict): boolean;

  /**
   * Game-wide state stored in a savegame next to the entities.
   */
  serialize(): SerializedData;

  /**
   * Restores what `serialize` produced.
   */
  deserialize(data: SerializedData): void;
}

/**
 * The static side of a game's server API class: how the engine creates and initializes it.
 */
export interface ServerGameConstructor {
  /**
   * Creates the game instance for one map load (spawning a server or changing level).
   */
  new (engineAPI: ServerEngineAPI): ServerGameInterface;

  /**
   * One-time module initialization, called once when the game module is loaded (e.g. to register cvars).
   */
  Init(serverEngineAPI: ServerEngineAPI): void;

  /**
   * Counterpart of `Init`. Reserved: the engine has no module-unload path yet and does not call it.
   */
  Shutdown(): void;
}

/**
 * Identification metadata a game module exports for logging, version checks and capability negotiation.
 */
export interface GameModuleIdentification {
  readonly name: string;
  readonly author: string;
  readonly version: readonly [number, number, number];
  readonly capabilities: readonly gameCapabilities[];
}

/**
 * The shape of a game module's `main.ts`, as the engine loads it. A game asserts
 * `satisfies GameModuleInterface` on its exports to have the compiler check it against the engine.
 */
export interface GameModuleInterface {
  readonly identification: GameModuleIdentification;
  readonly ServerGameAPI: ServerGameConstructor;
  readonly ClientGameAPI: ClientGameConstructor;
}
