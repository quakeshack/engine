import type { EdictData, EdictValueType, SerializableType } from '../../shared/GameInterfaces.ts';
import type { SzBuffer } from '../network/MSG.ts';
import type { ConsoleOutput } from '../common/Services.ts';
import type { Visibility } from '../common/model/BSP.ts';
import type { GameEventBus, ServerGameEventMap } from '../common/EventBus.ts';
import type Server from './Server.ts';

import { PmoveConfiguration } from '../../shared/Pmove.ts';
import Vector from '../../shared/Vector.ts';
import { moveTypes } from '../../shared/Defs.ts';
import * as Protocol from '../network/Protocol.ts';
import Cmd from '../common/Cmd.ts';
import Cvar from '../common/Cvar.ts';
import { CommonEngineAPI } from '../common/CommonEngineAPI.ts';
import { type GameEdition, type GameTrace, type InternalTraceLike, internalTraceToGameTrace } from '../common/GameApiSupport.ts';
import { ModelScope } from '../common/Mod.ts';
import type { ModelLoadOptions } from '../common/model/ModelLoadContext.ts';
import { EventDelivery } from '../../shared/EventDelivery.ts';
import { ModelPrecacheFlags } from '../../shared/ModelPrecacheFlags.ts';
import { HostError } from '../common/Errors.ts';
import { PrecacheKind, PrecacheMessage } from '../network/PrecacheMessage.ts';
import type { BaseModel } from '../common/model/BaseModel.ts';
import { ServerEdict } from './Edict.ts';
import type { ServerEntity } from '../../shared/ServerEntity.ts';
import { Navigation, type NavigationBox } from './Navigation.ts';

type ServerEntityFilter = ((entity: ServerEdict) => boolean) | null;

/**
 * What a game asks for when it precaches a model.
 */
export interface PrecacheModelOptions {
  /** Keep the model's triangles and poses, for entities that are solid as `SOLID_MESH`. */
  readonly meshCollision?: boolean;
  /**
   * Whether to look for the sidecar settings of an image sprite (`<model>.json`). `false` says there is none,
   * which saves the lookup on the server and, as a hint in the model list, on every client (a browser pays a
   * request for each file that is not there). Leaving it out keeps "drop in a sidecar and it works".
   */
  readonly sidecar?: boolean;
  /**
   * A model players wear: its skins get each player's shirt and pants colors on the clients, and player updates leave
   * out its index (`ModelPrecacheFlags.playerColors`). Leaving it out draws the model as it is.
   */
  readonly playerColors?: boolean;
}

/**
 * Normalize runtime entity references passed through dynamic spawn initial data.
 * @param initialData Initial field values supplied to SpawnEntity.
 * @returns Initial data with ServerEdict wrappers replaced by live entities.
 */
function normalizeEntityInitialData(initialData: Record<string, EdictValueType>): EdictData {
  const normalizedInitialData: EdictData = {};

  for (const [key, value] of Object.entries(initialData)) {
    normalizedInitialData[key] = value instanceof ServerEdict ? value.entity : value;
  }

  return normalizedInitialData;
}

/**
 * What a game's server side gets to see of the engine: the members of `ServerGameAPI.Init` and of the
 * constructor of `ServerGameAPI`. One instance belongs to one `Server`.
 */
export class ServerEngineAPI extends CommonEngineAPI {
  protected override readonly _cvarRealmFlag = Cvar.FLAG.SERVER;

  readonly #sv: Server;

  constructor(sv: Server, edition: () => GameEdition) {
    super(edition);
    this.#sv = sv;
  }

  /**
   * A game's console prints go to its server's console, which a dedicated server and a server worker capture.
   * @returns The server's console output.
   */
  protected override get _console(): ConsoleOutput {
    return this.#sv.con;
  }

  BroadcastPrint(str: string): void {
    this.#sv.broadcastPrint(str);
  }

  StartParticles(origin: Vector, direction: Vector, color: number, count: number): void {
    this.#sv.messages.startParticle(origin, direction, color, count);
  }

  /**
   * Starts a looping sound at a fixed place for every client, sent with the signon. Only while the map loads: the
   * signon reaches a client once, when it connects, so one started during play would be missing on every client
   * already connected, and on a loaded savegame as well. A sound looping on an entity does that job during play.
   * @returns False when the sound was not precached.
   * @throws HostError while the map runs.
   */
  SpawnAmbientSound(origin: Vector, sfxName: string, volume: number, attenuation: number): boolean {
    if (!this.#sv.server.loading) {
      throw new HostError(`ServerEngineAPI.SpawnAmbientSound: ${sfxName} started while the map runs, start it while the map loads`);
    }

    let index = 0;

    for (; index < this.#sv.server.soundPrecache.length; index++) {
      if (this.#sv.server.soundPrecache[index] === sfxName) {
        break;
      }
    }

    if (index === this.#sv.server.soundPrecache.length) {
      this.#sv.con.Print(`no precache: ${sfxName}\n`);
      return false;
    }

    const signon = this.#sv.server.signon;
    signon.writeByte(Protocol.svc.spawnstaticsound);
    signon.writeCoordVector(origin);
    signon.writeByte(index);
    signon.writeByte(volume * 255.0);
    signon.writeByte(attenuation * 64.0);

    return true;
  }

  /**
   * Plays a sound on an entity's channel for the clients that can hear it. A sound that was not precached is precached
   * now (a developer message says so), which reaches every client before the sound does.
   * @returns Always `true`.
   */
  StartSound(edict: ServerEdict, channel: number, sfxName: string, volume: number, attenuation: number): boolean {
    if (!this.#sv.server.soundPrecache.includes(sfxName)) {
      this.#sv.con.DPrint(`ServerEngineAPI.StartSound: ${sfxName} was not precached\n`);
      this.PrecacheSound(sfxName);
    }

    this.#sv.messages.startSound(edict, channel, sfxName, volume * 255.0, attenuation);

    return true;
  }

  Traceline(
    start: Vector,
    end: Vector,
    noMonsters: boolean,
    passEdict: ServerEdict | null,
    mins: Vector | null = null,
    maxs: Vector | null = null,
  ): GameTrace {
    const nullVec = Vector.origin;
    const moveType = noMonsters ? moveTypes.MOVE_NOMONSTERS : moveTypes.MOVE_NORMAL;
    const collision = this.#sv.collision as {
      move(
        start: Vector,
        mins: Vector,
        maxs: Vector,
        end: Vector,
        type: moveTypes,
        passedict: ServerEdict | null,
      ): InternalTraceLike;
    };
    const trace = collision.move(
      start,
      mins ? mins : nullVec,
      maxs ? maxs : nullVec,
      end,
      moveType,
      passEdict,
    );
    return internalTraceToGameTrace(trace);
  }

  /**
   * Define a lightstyle (e.g. aazzaa).
   * It will also send an update to all connected clients.
   */
  Lightstyle(styleId: number, sequenceString: string): void {
    const { server } = this.#sv;

    server.lightstyles[styleId] = sequenceString;

    if (server.loading) {
      return;
    }

    for (const client of this.#sv.svs.iterateSpawnedClients()) {
      client.message.writeByte(Protocol.svc.lightstyle);
      client.message.writeByte(styleId);
      client.message.writeString(sequenceString);
    }
  }

  /**
   * Find what contents the given point is in, using the active world collision backend.
   * @returns The contents constant.
   */
  DetermineStaticWorldContents(origin: Vector): number {
    return this.#sv.collision.pointContents(origin);
  }

  /**
   * Set an area portal's open or close state.
   */
  SetAreaPortalState(portalNum: number, open: boolean): void {
    if (this.#sv.server.worldmodel === null) {
      return;
    }

    this.#sv.server.worldmodel.areaPortals.setPortalState(portalNum, open);

    for (const client of this.#sv.svs.iterateSpawnedClients()) {
      client.message.writeByte(Protocol.svc.setportalstate);
      client.message.writeShort(portalNum);
      client.message.writeByte(open ? 1 : 0);
    }
  }

  /**
   * Check whether two areas are connected through open portals.
   * @returns True when the areas are connected.
   */
  AreasConnected(area0: number, area1: number): boolean {
    if (this.#sv.server.worldmodel === null) {
      return true;
    }

    return this.#sv.server.worldmodel.areaPortals.areasConnected(area0, area1);
  }

  /**
   * Return the portal number of a brush model: from its `portal` key, or derived from the map (BSP38).
   * @returns The portal number, or `-1` when none exists.
   */
  GetModelPortal(modelName: string): number {
    if (this.#sv.server.worldmodel === null) {
      return -1;
    }

    return this.#sv.server.worldmodel.modelPortalMap[modelName] ?? -1;
  }

  /**
   * Queues a level change, once per map. A server that is shutting down changes no level: the game may still ask while
   * the server drops its clients (a game that restarts its map when the last player leaves, for one).
   */
  ChangeLevel(mapname: string): void {
    if (!this.#sv.server.active || this.#sv.svs.changelevelIssued) {
      return;
    }

    Cmd.text += `changelevel ${mapname}\n`;
  }

  /**
   * Find all edicts around the origin within the given radius.
   * @returns Matching edicts.
   */
  FindInRadius(origin: Vector, radius: number, filterFn: ServerEntityFilter = null): ServerEdict[] {
    const vradius = new Vector(radius, radius, radius).multiply(1.5);
    const mins = origin.copy().subtract(vradius);
    const maxs = origin.copy().add(vradius);
    const edicts: ServerEdict[] = [];
    const tree = this.#sv.area.tree!;

    console.assert(tree !== null, 'this.#sv.area.tree must be initialized before radius queries');

    for (const ent of tree.getItemsInAABB(mins, maxs)) {
      if (ent.num === 0 || ent.isFree()) {
        continue;
      }

      const entity = ent.entity!;
      const eorg = origin.copy().subtract(entity.origin.copy().add(entity.mins.copy().add(entity.maxs).multiply(0.5)));

      if (eorg.len() > radius) {
        continue;
      }

      if (!filterFn || filterFn(ent)) {
        edicts.push(ent);
      }
    }

    return edicts; // used to be a generator, but we need to return an array due to changing linked lists in between
  }

  /**
   * Find the first edict whose field matches the value, in edict order: QuakeC's `find`. To walk every match, use
   * `IterateByFieldAndValue`.
   * Complexity: O(n) where n is the number of edicts in the server.
   * @param after Start the search after this edict, as a QuakeC `find` chain does; `null` searches from the world on.
   * @returns The first matching edict, or `null` when there is none (after `after`).
   */
  FindByFieldAndValue(field: string, value: EdictValueType, after: ServerEdict | null = null): ServerEdict | null {
    for (let index = after !== null ? after.num + 1 : 0; index < this.#sv.server.num_edicts; index++) {
      const ent = this.#sv.server.edicts[index] as ServerEdict;

      if (ent.isFree()) {
        continue;
      }

      const entity = ent.entity!;
      const entityFields = entity as ServerEntity & Record<string, EdictValueType | undefined>;

      if (entityFields[field] === value) {
        return ent;
      }
    }

    return null;
  }

  // TODO: optimize lookups by using maps for fields such as classname, target, targetname
  /**
   * Walk all edicts whose field matches the value, in edict order. The walk is lazy: it sees what changes while it
   * runs (an edict spawned or removed by the loop's body), so collect it with `Array.from` first to act on a fixed list.
   * Complexity: O(n) where n is the number of edicts in the server.
   * @yields Matching edicts.
   */
  *IterateByFieldAndValue(field: string, value: EdictValueType): Generator<ServerEdict, void, void> {
    for (let index = 0; index < this.#sv.server.num_edicts; index++) {
      const ent = this.#sv.server.edicts[index] as ServerEdict;

      if (ent.isFree()) {
        continue;
      }

      const entity = ent.entity!;
      const entityFields = entity as ServerEntity & Record<string, EdictValueType | undefined>;

      if (entityFields[field] === value) {
        yield ent;
      }
    }
  }

  /**
   * Walk all edicts that match the filter, in edict order, every edict in use without one. The walk is lazy: it sees
   * what changes while it runs, so collect it with `Array.from` first to act on a fixed list.
   * Complexity: O(n) where n is the number of edicts in the server.
   * @yields Matching edicts.
   */
  *IterateByFilter(filterFn: ServerEntityFilter = null): Generator<ServerEdict, void, void> {
    for (let index = 0; index < this.#sv.server.num_edicts; index++) {
      const ent = this.#sv.server.edicts[index] as ServerEdict;

      if (ent.isFree()) {
        continue;
      }

      if (!filterFn || filterFn(ent)) {
        yield ent;
      }
    }
  }

  /**
   * Walk the edicts of the players who are in the game (spawned). The walk is lazy: a player who drops or joins while
   * it runs may or may not be seen.
   * @yields The players' edicts.
   */
  *IterateClients(): Generator<ServerEdict, void, void> {
    for (const client of this.#sv.svs.iterateSpawnedClients()) {
      yield client.edict;
    }
  }

  GetEdictById(edictId: number): ServerEdict | null {
    if (edictId < 0 || edictId >= this.#sv.server.num_edicts) {
      return null;
    }

    return this.#sv.server.edicts[edictId];
  }

  /**
   * Precaches a sound for this map. While the map runs, the sound is announced to every connected client
   * (`svc.precache`), so a sound can be precached at any time; one started in the same frame reaches the clients after
   * its announcement.
   * @throws HostError when the list is full: sound messages carry the index as a byte.
   */
  PrecacheSound(sfxName: string): void {
    console.assert(typeof sfxName === 'string', 'sfxName must be a string');

    const server = this.#sv.server;

    if (server.soundPrecache.includes(sfxName)) {
      return;
    }

    if (server.soundPrecache.length > PrecacheMessage.MAX_INDEX) {
      throw new HostError(`ServerEngineAPI.PrecacheSound: no room for ${sfxName}, a map has at most ${PrecacheMessage.MAX_INDEX} sounds`);
    }

    server.soundPrecache.push(sfxName);

    if (server.loading) {
      return;
    }

    const index = server.soundPrecache.length - 1;
    this.#sv.messages.broadcastPrecache(PrecacheKind.sound, index, sfxName);
    server.soundsAnnouncedThisFrame.add(index);
  }

  /**
   * Precaches a model for this map. The server keeps only what it reads from a model (its bounds) unless told
   * otherwise: an entity that is solid as `SOLID_MESH` is traced against the model's triangles (an MDL's, an OBJ's or
   * a skeletal model's posed ones), so whoever precaches its model has to pass `{ meshCollision: true }`. Precaching a model again with the option reloads
   * it with its geometry. A `SOLID_MESH` entity whose model was precached without it falls back to its
   * bounding box and the server prints a warning. A model players wear passes `{ playerColors: true }`.
   *
   * A model can be precached while the map runs as well: it is announced to every connected client (`svc.precache`),
   * which loads it and draws it on the entities that use it once it has loaded; until then they show no model. Brush
   * models (`.bsp`) are the exception, their faces need room in the clients' lightmap atlas, which is built when the map
   * loads.
   * @throws HostError for a brush model while the map runs, and when the list is full: entity updates carry the index
   * as a byte.
   */
  PrecacheModel(modelName: string, options: PrecacheModelOptions = {}): void {
    console.assert(typeof modelName === 'string', 'modelName must be a string');

    const server = this.#sv.server;
    const loadOptions: ModelLoadOptions = {
      collisionGeometry: options.meshCollision === true,
      sidecar: options.sidecar !== false,
      playerColors: options.playerColors === true,
    };
    const index = server.modelPrecache.indexOf(modelName);

    if (index === -1) {
      if (!server.loading && ServerEngineAPI.#isBrushModel(modelName)) {
        throw new HostError(`ServerEngineAPI.PrecacheModel: ${modelName} is a brush model, precache it while the map loads`);
      }

      if (server.modelPrecache.length > PrecacheMessage.MAX_INDEX) {
        throw new HostError(`ServerEngineAPI.PrecacheModel: no room for ${modelName}, a map has at most ${PrecacheMessage.MAX_INDEX} models`);
      }

      const newIndex = server.modelPrecache.push(modelName) - 1;
      server.modelPrecacheFlags[newIndex] = ServerEngineAPI.#precacheFlagsOf(loadOptions);
      this.#storeLoadingModel(newIndex, this.#sv.mod.ForNameAsync(modelName, true, ModelScope.server, loadOptions));
      this.#announceModel(newIndex);
      return;
    }

    // Already precached, possibly with less than is asked now: it is loaded again only when that is the case, with
    // what every precache of it asked for, so a later precache that wants more wins over an earlier one that wanted
    // less and keeps what that one wanted. A model that is still loading may be loading without what is asked now, so
    // it is asked for again (the cache shares the load).
    const current = this.#sv.server.models[index];
    const hasGeometry = current !== null && !(current instanceof Promise) && current.hasCollisionGeometry;
    const flags = this.#sv.server.modelPrecacheFlags[index];
    const hadSidecarSkipped = (flags & ModelPrecacheFlags.noSidecar) !== 0;
    const hadPlayerColors = (flags & ModelPrecacheFlags.playerColors) !== 0;

    if ((loadOptions.collisionGeometry && !hasGeometry) || (loadOptions.sidecar && hadSidecarSkipped) || (loadOptions.playerColors && !hadPlayerColors)) {
      const mergedOptions: ModelLoadOptions = {
        collisionGeometry: loadOptions.collisionGeometry || hasGeometry,
        sidecar: loadOptions.sidecar || !hadSidecarSkipped,
        playerColors: loadOptions.playerColors || hadPlayerColors,
      };

      const mergedFlags = ServerEngineAPI.#precacheFlagsOf(mergedOptions);

      server.modelPrecacheFlags[index] = mergedFlags;
      this.#storeLoadingModel(index, this.#sv.mod.ForNameAsync(modelName, true, ModelScope.server, mergedOptions));

      // Collision geometry is the server's own; the clients only hear of hints that change what they load.
      if (mergedFlags !== flags) {
        this.#announceModel(index);
      }
    }
  }

  /**
   * Tells the connected clients about a model precached while the map runs; nothing while it loads, the clients get
   * the whole list in `serverdata` then. Brush models are left out: they are only precached while the map loads.
   */
  #announceModel(index: number): void {
    const server = this.#sv.server;
    const modelName = server.modelPrecache[index];

    if (server.loading || ServerEngineAPI.#isBrushModel(modelName)) {
      return;
    }

    this.#sv.messages.broadcastPrecache(PrecacheKind.model, index, modelName, server.modelPrecacheFlags[index]);
  }

  static #isBrushModel(modelName: string): boolean {
    return modelName.toLowerCase().endsWith('.bsp');
  }

  /**
   * The hints the clients get with a model of the precache list.
   * @returns The flags for these load options.
   */
  static #precacheFlagsOf(loadOptions: ModelLoadOptions): ModelPrecacheFlags {
    return (loadOptions.sidecar ? ModelPrecacheFlags.none : ModelPrecacheFlags.noSidecar)
      | (loadOptions.playerColors ? ModelPrecacheFlags.playerColors : ModelPrecacheFlags.none);
  }

  /**
   * Puts a model that is loading into its precache entry. While a map loads, `Server.WaitForPrecachedResources` swaps
   * every entry for the model it resolves to; a precache during play (an entity spawned later) is swapped here when it
   * resolves, or the entry would stay a promise and collision, `setModel` and the model queries would never see the model.
   */
  #storeLoadingModel(index: number, loading: Promise<BaseModel | null>): void {
    const models = this.#sv.server.models;
    models[index] = loading;

    void loading.then((model) => {
      if (models[index] === loading) {
        models[index] = model;
      }
    });
  }

  /**
   * How long a sequence of a model plays, for effects that remove themselves when it is over.
   * @param modelName A model that was precached and has finished loading.
   * @param sequence The `sequence` of an entity that plays it (the `frame` for a Quake `.spr`, which has no
   * sequences), 0 for a model with a single one.
   * @returns Seconds, `Infinity` when the sequence repeats forever, 0 when it holds a single picture or pose and for a
   * model that has no sequences. See [Sprites](docs/sprites.md) and [Skeletal models](docs/skeletal-models.md).
   */
  GetSequenceDuration(modelName: string, sequence = 0): number {
    return this.#findLoadedModel(modelName, 'GetSequenceDuration').sequenceDuration(sequence);
  }

  /**
   * Finds a named sequence of a model, so a game does not depend on their order.
   * @param modelName A model that was precached and has finished loading.
   * @param name The name of the sequence in the model's file or settings file.
   * @returns The `sequence` that selects it, -1 when the model has no sequence of that name.
   */
  GetSequenceIndex(modelName: string, name: string): number {
    return this.#findLoadedModel(modelName, 'GetSequenceIndex').sequenceIndex(name);
  }

  /**
   * Finds a tag of a model, a named place on it such as the muzzle of a weapon or the hand of a monster. Every joint of
   * a skeletal model is one. See [Skeletal models](docs/skeletal-models.md#tags).
   * @param modelName A model that was precached and has finished loading.
   * @param tagName The name of the tag.
   * @returns The tag's index, -1 when the model has no tag of that name, and for a model that has no tags.
   */
  GetTagIndex(modelName: string, tagName: string): number {
    return this.#findLoadedModel(modelName, 'GetTagIndex').getTagIndex(tagName);
  }

  #findLoadedModel(modelName: string, caller: string): BaseModel {
    if (!this.#sv.server.modelPrecache.includes(modelName)) {
      throw new HostError(`ServerEngineAPI.${caller}: ${modelName} not precached`);
    }

    const model = this.#sv.mod.ResolveScopedModel(modelName, ModelScope.server);

    if (model === null) {
      throw new HostError(`ServerEngineAPI.${caller}: ${modelName} has not finished loading, ask once the map is running`);
    }

    return model;
  }

  /**
   * Spawn an Edict, not an entity.
   * @returns The spawned edict, or `null` on failure.
   */
  SpawnEntity<T = ServerEntity>(classname: string, initialData: Record<string, EdictValueType> = {}): (Omit<ServerEdict, 'entity'> & { entity: T }) | null {
    const edict = this.#sv.ed.Alloc();
    const normalizedInitialData = normalizeEntityInitialData(initialData);

    try {
      const gameAPI = this.#sv.server.gameAPI;
      console.assert(gameAPI !== null, 'server gameAPI must exist before spawning entities');

      if (gameAPI === null) {
        edict.freeEdict();
        return null;
      }

      const entity = gameAPI.prepareEntity(edict, classname, normalizedInitialData);

      if (entity === null) {
        edict.freeEdict();
        return null;
      }

      edict.entity = entity;

      if (!gameAPI.spawnPreparedEntity(edict)) {
        edict.freeEdict();
        return null;
      }
    } catch (e) {
      edict.freeEdict();
      throw e;
    }

    return edict as unknown as Omit<ServerEdict, 'entity'> & { entity: T };
  }

  IsLoading(): boolean {
    return this.#sv.server.loading;
  }

  /**
   * Make all clients play the specified audio track. It is sent reliably, because nothing says it again.
   */
  PlayTrack(track: number): void {
    for (const client of this.#sv.svs.iterateJoinedClients()) {
      client.message.writeByte(Protocol.svc.cdtrack);
      client.message.writeByte(track);
      client.message.writeByte(0); // unused
    }
  }

  /**
   * Write a client event into the specified destination buffer.
   */
  #writeClientEvent(destination: SzBuffer, eventCode: number, args: readonly SerializableType[]): void {
    console.assert(typeof eventCode === 'number', 'eventCode must be a number');

    destination.writeByte(Protocol.svc.clientevent);
    destination.writeByte(eventCode);

    destination.writeSerializables(args);
  }

  /**
   * Dispatch a client event to everyone. A reliable one also goes to a player who is still joining, once the game put
   * them into the map (`PutClientInServer`): what the game told them there is brought up to date. The unreliable ones go
   * out with this frame's datagram, to the players who are in the game.
   * @param delivery What becomes of the event when a datagram is lost or full, see {@link EventDelivery}.
   * @param eventCode The game's opcode, which its client game handles.
   * @param args What the event carries.
   */
  BroadcastClientEvent(delivery: EventDelivery, eventCode: number, ...args: SerializableType[]): void {
    switch (delivery) {
      case EventDelivery.reliable:
        // Straight into each client's message, not into `reliable_datagram`, which is appended at the end of the frame:
        // the event keeps its place among the ones sent to a single player.
        for (const client of this.#sv.svs.iterateJoinedClients()) {
          this.#writeClientEvent(client.message, eventCode, args);
        }
        break;

      case EventDelivery.expedited:
        this.#writeClientEvent(this.#sv.server.expedited_datagram, eventCode, args);
        break;

      case EventDelivery.effect:
        this.#writeClientEvent(this.#sv.server.datagram, eventCode, args);
        break;

      default:
        break;
    }
  }

  /**
   * Dispatch a client event to one player. One for a player who has not joined the map yet goes nowhere: their client
   * has no game to hand it to, and the game is asked to tell them everything when they join (`PutClientInServer`).
   * @param receiverPlayerEdict The edict of a connected player.
   * @param delivery What becomes of the event when a datagram is lost, see {@link EventDelivery}. An effect in the world
   * is everyone's, so there is no `effect` for one player.
   * @param eventCode The game's opcode, which its client game handles.
   * @param args What the event carries.
   */
  DispatchClientEvent(
    receiverPlayerEdict: ServerEdict,
    delivery: Exclude<EventDelivery, EventDelivery.effect>,
    eventCode: number,
    ...args: SerializableType[]
  ): void {
    console.assert(receiverPlayerEdict instanceof ServerEdict && receiverPlayerEdict.isClient(), 'emitterEdict must be a ServerEdict connected to a client');
    console.assert(receiverPlayerEdict.getClient() !== null, 'receiverPlayerEdict must have a client');

    const receiverClient = receiverPlayerEdict.getClient()!;

    if (!receiverClient.joined) {
      return;
    }

    const destination = delivery === EventDelivery.reliable ? receiverClient.message : receiverClient.expedited_message;

    this.#writeClientEvent(destination, eventCode, args);
  }

  /**
   * Return a series of waypoints from start to end.
   * @deprecated use NavigateAsync instead
   * @param box The walking monster's box, see {@link ServerEngineAPI#NavigateAsync}.
   * @returns The waypoints from start to end, or `null` when no path could be found.
   */
  Navigate(start: Vector, end: Vector, box: NavigationBox | null = null): Vector[] | null {
    return this.#sv.server.navigation?.findPath(start, end, Navigation.hullFor(box)) ?? null;
  }

  /**
   * Return a series of waypoints from start to end asynchronously.
   * Without a box the path may drop off ledges, as a player can. With a walking monster's `mins` and `maxs` it only
   * takes links a monster of that size walks: no drops, no gaps the monster's box won't stand over, no passages too
   * narrow for it (two sizes: Quake's hull 1, 32 wide, and hull 2, 64 wide, for anything bigger).
   * @param box The walking monster's box, or `null` for a player.
   * @returns The waypoints from start to end, or `null` when no path could be found.
   */
  NavigateAsync(start: Vector, end: Vector, box: NavigationBox | null = null): Promise<Vector[] | null> {
    return this.#sv.server.navigation?.findPathAsync(start, end, Navigation.hullFor(box)) ?? Promise.resolve(null);
  }

  /**
   * Tells navigation whom a mover (a door, say) blocks while it stands where the map draws it or moves: the links it
   * cuts there are left out of monster paths, player paths (no box given to `NavigateAsync`), or both. A mover never
   * reported blocks nobody. Report every change, and again after a saved game restored the mover.
   * @param edict The mover, a brush entity with its own model (`*12`).
   * @param monsters Whether walking monsters can't pass it.
   * @param players Whether players can't pass it.
   */
  SetNavigationBlocked(edict: ServerEdict, monsters: boolean, players: boolean): void {
    const model = edict.entity?.model ?? null;

    console.assert(model !== null && model.startsWith('*'), 'SetNavigationBlocked requires a brush entity with its own model');

    if (model === null) {
      return;
    }

    this.#sv.server.navigation?.setMoverBlocked(model, monsters, players);
  }

  GetPHS(origin: Vector): Visibility {
    const worldmodel = this.#sv.server.worldmodel;
    console.assert(worldmodel !== null, 'server worldmodel required for PHS queries');
    return worldmodel!.getPhsByPoint(origin);
  }

  GetPVS(origin: Vector): Visibility {
    const worldmodel = this.#sv.server.worldmodel;
    console.assert(worldmodel !== null, 'server worldmodel required for PVS queries');
    return worldmodel!.getPvsByPoint(origin);
  }

  /**
   * Get the area index for a world position.
   * @returns The area index, where `0` means outside or invalid.
   */
  GetAreaForPoint(origin: Vector): number {
    const worldmodel = this.#sv.server.worldmodel;
    console.assert(worldmodel !== null, 'server worldmodel required for area queries');
    return worldmodel!.leafTable.areas[worldmodel!.getLeafIndexForPoint(origin)];
  }

  /**
   * Set the player movement configuration. This is used by the PMove code to determine how the player should move.
   */
  SetPmoveConfiguration(config: PmoveConfiguration): void {
    console.assert(config instanceof PmoveConfiguration, 'config must be an instance of PmoveConfiguration');
    console.assert(this.#sv.pmove !== null, 'this.#sv.pmove must exist before setting configuration');

    this.#sv.pmove!.configuration = config;
  }

  /**
   * How many players this server takes, set by the `maxplayers` command before it started.
   * @returns The number of player slots.
   */
  get maxPlayers(): number {
    return this.#sv.svs.maxclients;
  }

  /**
   * Server game event bus, reset on every map load. See `moduleEventBus` for a listener that has to outlive a map.
   * @returns The active server event bus.
   */
  get eventBus(): GameEventBus<ServerGameEventMap> {
    return this.#sv.server.eventBus;
  }

  /**
   * A second bus alongside `eventBus`, living for the whole game module instead of one map: it is not wiped when a
   * map spawns or shuts down, so a listener set up once (in the static `ServerGameAPI.Init`) keeps working. It is
   * given the same engine events as `eventBus`. A listener made on `eventBus` in `Init` is dropped at the first spawn.
   * @returns The module-lifetime event bus.
   */
  get moduleEventBus(): GameEventBus<ServerGameEventMap> {
    return this.#sv.moduleScope.events;
  }
}
