import type { ClientDynamicLight, ClientEdict } from './ClientEntities.ts';
import { EntityTags } from './EntityTags.ts';
import { BitmapFont, type BitmapFontConfig } from './BitmapFont.ts';
import type { GLTexture } from './GL.ts';
import type { BaseModel } from '../common/model/BaseModel.ts';
import { JointAdjustments } from '../common/model/JointAdjustments.ts';
import { SkeletalModel } from '../common/model/SkeletalModel.ts';
import type { DiscoveredSession, SessionDiscoveryStatus } from './menu/SessionDiscovery.ts';
import type { SaveSlotInfo } from './menu/SaveSlots.ts';

import { type GameTrace, type InternalTraceLike, internalTraceToGameTrace } from '../common/GameApiSupport.ts';
import { CommonEngineAPI } from '../common/CommonEngineAPI.ts';
import { PmoveConfiguration } from '../../shared/Pmove.ts';
import Vector from '../../shared/Vector.ts';
import { content, intermissionMode, solid, type voiceStatus } from '../../shared/Defs.ts';
import * as Protocol from '../network/Protocol.ts';
import { clientConnectionState } from '../common/Def.ts';
import Key, { KeyDestination } from './Key.ts';
import { Action, ColorPicker, Image, KeyBindItem, Label, MenuItem, NumberInput, SaveSlotItem, Slider, Spacer, Textbox, Toggle } from './menu/MenuItem.ts';
import { DialogPage, GridLayout, ImageBasedLayout, ListLayout, ListPage, MenuPage, VerticalLayout } from './menu/MenuPage.ts';
import { MenuViewport } from './menu/MenuViewport.ts';
import type { MenuPic } from './Menu.ts';
import SessionDiscovery from './menu/SessionDiscovery.ts';
import SaveSlotsService from './menu/SaveSlots.ts';
import { SFX as SFXValue } from './Sound.ts';
import VID from './VID.ts';
import type { ClientGameEventMap, GameEventBus } from '../common/EventBus.ts';
import Cmd from '../common/Cmd.ts';
import Cvar from '../common/Cvar.ts';
import { HostError } from '../common/Errors.ts';
import W from '../common/W.ts';
import PostProcess from './renderer/postprocess/PostProcess.ts';
import type { PostProcessPulseDescriptor, PostProcessPulseOptions, PostProcessStack, PostProcessStackOptions, ViewInput, ViewResult } from '../../shared/GameInterfaces.ts';
import ConsoleOverlay from './ConsoleOverlay.ts';
import { clientRuntimeState, clientStaticState, type ScoreSlot } from './ClientState.ts';
import { clientCollision, clientPmove, type ClientCollisionTarget } from './ClientPhysics.ts';
import CL from './CL.ts';
import Particles from './renderer/effects/Particles.ts';
import Decals from './renderer/effects/Decals.ts';
import M from './Menu.ts';
import Host from '../common/Host.ts';
import ClientHost from './ClientHost.ts';
import Draw, { type DrawSpriteOptions } from './Draw.ts';
import SpriteAssets, { type LoadSpriteOptions } from './renderer/sprite/SpriteAssets.ts';
import type { SpritePlayback } from './renderer/sprite/SpritePlayback.ts';
import S from './Sound.ts';
import FirstPersonView from './view/FirstPersonView.ts';
import viewCvars from './view/ViewCvars.ts';
import Viewport from './view/Viewport.ts';
import Camera from './renderer/scene/Camera.ts';
import ModelPreview, { type DrawModelOptions } from './renderer/scene/ModelPreview.ts';
import Visibility from './renderer/scene/Visibility.ts';
import VoiceChat, { type VoiceMicrophone } from './voice/VoiceChat.ts';

interface ClientTraceOptions {
  readonly includeEntities?: boolean;
  readonly passEntityId?: number | null;
  readonly filter?: ((entity: ClientEdict) => boolean) | null;
}

type ClientEntityFilter = ((entity: ClientEdict) => boolean) | null;
type CommandCallback = (...args: string[]) => void | Promise<void>;

/**
 * Return whether the entity can be traced against.
 * @returns True when the entity can be traced against.
 */
function isTraceableClientSolid(entity: ClientEdict): boolean {
  return entity.solid === solid.SOLID_BBOX
    || entity.solid === solid.SOLID_SLIDEBOX
    || entity.solid === solid.SOLID_BSP
    || entity.solid === solid.SOLID_MESH;
}

/**
 * Return the extents used for tracing the entity.
 * @returns The mins/maxs extents used for tracing.
 */
function getClientTraceExtents(entity: ClientEdict): { mins: Vector; maxs: Vector } {
  if (entity.model !== null && entity.mins.isOrigin() && entity.maxs.isOrigin()) {
    return {
      mins: entity.model.mins,
      maxs: entity.model.maxs,
    };
  }

  return {
    mins: entity.mins,
    maxs: entity.maxs,
  };
}

/**
 * Compute the client's world-space trace bounds.
 */
function computeClientTraceBounds(entity: ClientEdict, absmin: Vector, absmax: Vector): void {
  const { mins, maxs } = getClientTraceExtents(entity);

  if (!entity.angles.isOrigin()) {
    const basis = entity.angles.toRotationMatrix();
    const forward = new Vector(basis[0], basis[1], basis[2]);
    const right = new Vector(basis[3], basis[4], basis[5]);
    const up = new Vector(basis[6], basis[7], basis[8]);

    const centerX = (mins[0] + maxs[0]) * 0.5;
    const centerY = (mins[1] + maxs[1]) * 0.5;
    const centerZ = (mins[2] + maxs[2]) * 0.5;
    const extentsX = (maxs[0] - mins[0]) * 0.5;
    const extentsY = (maxs[1] - mins[1]) * 0.5;
    const extentsZ = (maxs[2] - mins[2]) * 0.5;

    const worldCenter = entity.origin.copy()
      .add(forward.copy().multiply(centerX))
      .add(right.copy().multiply(centerY))
      .add(up.copy().multiply(centerZ));

    const worldExtentX = Math.abs(forward[0]) * extentsX + Math.abs(right[0]) * extentsY + Math.abs(up[0]) * extentsZ;
    const worldExtentY = Math.abs(forward[1]) * extentsX + Math.abs(right[1]) * extentsY + Math.abs(up[1]) * extentsZ;
    const worldExtentZ = Math.abs(forward[2]) * extentsX + Math.abs(right[2]) * extentsY + Math.abs(up[2]) * extentsZ;

    absmin.setTo(
      worldCenter[0] - worldExtentX,
      worldCenter[1] - worldExtentY,
      worldCenter[2] - worldExtentZ,
    );
    absmax.setTo(
      worldCenter[0] + worldExtentX,
      worldCenter[1] + worldExtentY,
      worldCenter[2] + worldExtentZ,
    );
    return;
  }

  absmin.set(entity.origin).add(mins);
  absmax.set(entity.origin).add(maxs);
}

/**
 * Return whether the two AABBs overlap.
 * @returns True when the AABBs overlap.
 */
function traceBoundsOverlap(traceMins: Vector, traceMaxs: Vector, entityMins: Vector, entityMaxs: Vector): boolean {
  return !(
    traceMins[0] > entityMaxs[0]
    || traceMins[1] > entityMaxs[1]
    || traceMins[2] > entityMaxs[2]
    || traceMaxs[0] < entityMins[0]
    || traceMaxs[1] < entityMins[1]
    || traceMaxs[2] < entityMins[2]
  );
}

/**
 * Resolve the best trace including eligible client entities.
 * @returns The best trace including eligible client entities.
 */
function traceClientEntities(
  start: Vector,
  end: Vector,
  worldTrace: InternalTraceLike,
  options: ClientTraceOptions,
): InternalTraceLike {
  const traceMins = new Vector(
    Math.min(start[0], worldTrace.endpos[0]),
    Math.min(start[1], worldTrace.endpos[1]),
    Math.min(start[2], worldTrace.endpos[2]),
  );
  const traceMaxs = new Vector(
    Math.max(start[0], worldTrace.endpos[0]),
    Math.max(start[1], worldTrace.endpos[1]),
    Math.max(start[2], worldTrace.endpos[2]),
  );
  const entityMins = new Vector();
  const entityMaxs = new Vector();

  let bestTrace: InternalTraceLike = worldTrace;

  for (const entity of clientRuntimeState.clientEntities.iterateEntities()) {
    if (entity.num === 0 || entity.free || entity.origin.isInfinite() || entity.model === null) {
      continue;
    }

    if (!isTraceableClientSolid(entity)) {
      continue;
    }

    if (options.passEntityId !== null && options.passEntityId !== undefined && entity.num === options.passEntityId) {
      continue;
    }

    if (options.filter !== null && options.filter !== undefined && !options.filter(entity)) {
      continue;
    }

    computeClientTraceBounds(entity, entityMins, entityMaxs);

    if (!traceBoundsOverlap(traceMins, traceMaxs, entityMins, entityMaxs)) {
      continue;
    }

    const target: ClientCollisionTarget = { entity };
    const trace: InternalTraceLike = clientCollision.clipMoveToEntity(
      target,
      start,
      Vector.origin,
      Vector.origin,
      bestTrace.endpos,
    );

    if (trace.allsolid || trace.startsolid || trace.fraction < bestTrace.fraction) {
      bestTrace = trace;
    }
  }

  return bestTrace;
}

/**
 * What a game's client side gets to see of the engine: the members of `ClientGameAPI.Init` and of the
 * constructor of `ClientGameAPI`. One instance belongs to one page, the composition root installs it.
 */
export class ClientEngineAPI extends CommonEngineAPI {
  protected override readonly _cvarRealmFlag = Cvar.FLAG.CLIENT;

  RegisterCommand(name: string, callback: CommandCallback): void {
    Cmd.AddCommand(name, callback);
  }

  UnregisterCommand(name: string): void {
    Cmd.RemoveCommand(name);
  }

  /**
   * Sends a command to the game's server code, which gets it as `ServerGameInterface.ClientCommand`. It arrives for
   * certain and in order, on its own: neither with the player's movement nor in the place of an impulse. Nothing is sent
   * while not connected and during a demo.
   * @param name The name, which must not be one of the engine's own commands.
   * @param args Numbers arrive without a loss of precision. Texts must not have quotes or line breaks in them.
   */
  SendCommand(name: string, ...args: ReadonlyArray<string | number>): void {
    if (clientStaticState.state !== clientConnectionState.connected || clientStaticState.demoplayback) {
      return;
    }

    console.assert(args.every((arg) => !/["\n]/.test(String(arg))), 'a command cannot carry quotes or line breaks', name);

    clientStaticState.message.writeByte(Protocol.clc.stringcmd);
    clientStaticState.message.writeString([name, ...args.map((arg) => `"${arg}"`)].join(' '));
  }

  /**
   * Load a texture from a lump.
   * @returns The loaded texture.
   */
  LoadPicFromLump(name: string): GLTexture {
    return Draw.LoadPicFromLumpDeferred(name);
  }

  /**
   * Load a texture from a WAD.
   * @returns The loaded texture.
   */
  LoadPicFromWad(name: string): GLTexture {
    return Draw.LoadPicFromWad(name);
  }

  /**
   * Load a texture from a file.
   * @returns The loaded texture.
   */
  LoadPicFromFile(filename: string): Promise<GLTexture> {
    return Draw.LoadPicFromFile(filename);
  }

  /**
   * Loads an animated image or sprite sheet for the screen (HUD, screen effects): any file a world sprite can be, with
   * its settings file, sequences and regions. The images are loaded once per file and shared, every call returns a
   * playback of its own. See [Sprites](docs/sprites.md).
   * @param filename A GIF, PNG/APNG, WebP, Aseprite, Half-Life or Quake sprite in the game's search path.
   * @param options Whether to look for the settings file, which clock the playback follows.
   * @returns A playback of the first sequence, to draw with {@link ClientEngineAPI.DrawSprite}.
   * @throws when the file does not exist or is no sprite.
   */
  LoadSprite(filename: string, options: LoadSpriteOptions = {}): Promise<SpritePlayback> {
    return SpriteAssets.Load(filename, options);
  }

  /**
   * Load a fixed-grid bitmap font atlas from a file (e.g. a stylized header font), described by
   * `config`'s charset and glyph/cell metrics.
   * @returns The loaded font.
   */
  LoadBitmapFont(filename: string, config: Omit<BitmapFontConfig, 'texture'>): Promise<BitmapFont> {
    return BitmapFont.FromImageFile(filename, config);
  }

  /**
   * Play a sound effect.
   */
  PlaySound(sfx: SFXValue): void {
    S.LocalSound(sfx);
  }

  /**
   * Play a sound effect at a place in the world, for one that belongs to no entity (an impact, an explosion). It is
   * left out when the listener cannot hear the place (outside its potentially hearable set).
   * @param sfx A sound from `LoadSound`.
   * @param origin Where it is heard from.
   * @param volume From 0 to 1.
   * @param attenuation How fast it fades with distance, an `attn` value (1, `ATTN_NORM`: normal).
   */
  PlaySoundAt(sfx: SFXValue, origin: Vector, volume = 1.0, attenuation = 1.0): void {
    if (!S.IsPositionAudible(origin)) {
      return;
    }

    S.StartSound(-1, 0, sfx, origin, volume, attenuation);
  }

  /**
   * Load a sound effect. Can be used with PlaySound and PlaySoundAt.
   * @returns The loaded sound effect.
   */
  LoadSound(sfxName: string): SFXValue {
    const sfx = S.PrecacheSound(sfxName);

    console.assert(sfx !== null, 'sound must be precached before being returned', sfxName);

    return sfx!;
  }

  /**
   * Draw a picture at the specified position.
   */
  DrawPic(x: number, y: number, pic: GLTexture, scale = 1.0): void {
    Draw.Pic(x, y, pic, scale);
  }

  /**
   * Draws what a sprite playback shows now, at screen coordinates like {@link ClientEngineAPI.DrawPic}: the top left
   * corner of the image (or of the region) is at `x, y`. A full-screen effect is a sprite sized to the screen.
   * @param x The x position.
   * @param y The y position.
   * @param playback From {@link ClientEngineAPI.LoadSprite}.
   * @param options `scale`, `region` (a name), `tint` (red, green, blue from 0 to 1) and `alpha`.
   * @throws RangeError when the sprite has no region of the name `options.region` gives.
   */
  DrawSprite(x: number, y: number, playback: SpritePlayback, options: DrawSpriteOptions = {}): void {
    Draw.Sprite(x, y, playback, options);
  }

  /**
   * Draws a model into a rectangle of the screen (a menu, the HUD), at screen coordinates like
   * {@link ClientEngineAPI.DrawPic}. It is centered and as large as fits the rectangle, at a size that stays the same
   * while `options.angles` turns its yaw. It is lit by a light of its own, whatever the map looks like, and what was
   * drawn before shows around it. Only its opaque surfaces are drawn; for a sprite use
   * {@link ClientEngineAPI.DrawSprite}.
   * @param x The x position of the top left corner.
   * @param y The y position of the top left corner.
   * @param width The width of the rectangle.
   * @param height The height of the rectangle.
   * @param model A model the server precached, from {@link ClientEngineAPI.FindModel}.
   * @param options `skin`, `frame`, `angles` (how it is turned toward the viewer, see {@link DrawModelOptions}) and
   * `brightness` (from 0 to 1).
   */
  DrawModel(x: number, y: number, width: number, height: number, model: BaseModel, options: DrawModelOptions = {}): void {
    ModelPreview.Draw(x, y, width, height, model, options);
  }

  /**
   * Draw a string on the screen at the specified position.
   */
  DrawString(x: number, y: number, str: string, scale = 1.0, color = new Vector(1.0, 1.0, 1.0)): void {
    Draw.String(x, y, str, scale, color);
  }

  /**
   * Fill a rectangle with a solid color.
   */
  DrawRect(x: number, y: number, w: number, h: number, c: Vector, a = 1.0): void {
    Draw.Fill(x, y, w, h, c, a);
  }

  /**
   * Translate a palette index into an RGB color vector.
   * @returns The RGB color vector.
   */
  IndexToRGB(index: number): [number, number, number] {
    return W.IndexToRGB(index);
  }

  /**
   * Translate world coordinates to screen coordinates.
   * @returns Screen coordinates, or `null` if the point is behind the camera.
   */
  WorldToScreen(origin: Vector): Vector | null {
    return Camera.WorldToScreen(origin);
  }

  /**
   * Walks every entity of the game, both client-only and server entities. The walk is lazy: it sees changes made
   * during it, so collect into an array first when the loop spawns or frees entities.
   * @yields Client entities.
   */
  *IterateEntities(filter: ClientEntityFilter = null): Generator<ClientEdict, void, void> {
    for (const entity of clientRuntimeState.clientEntities.iterateEntities()) {
      if (filter && !filter(entity)) {
        continue;
      }

      yield entity;
    }
  }

  /**
   * Walks the entities staged for drawing this frame, both client-only and server entities. The walk is lazy: it sees
   * changes made during it.
   * @yields Visible client entities.
   */
  *IterateVisibleEntities(filter: ClientEntityFilter = null): Generator<ClientEdict, void, void> {
    for (const entity of clientRuntimeState.clientEntities.iterateVisibleEntities()) {
      if (filter && !filter(entity)) {
        continue;
      }

      yield entity;
    }
  }

  /**
   * Perform a trace line in the client game world.
   * By default this traces static world geometry only.
   * Keep this legacy entry point aligned with the server-side Traceline name so
   * client tracing can grow into entity-aware behavior later without another API
   * rename.
   * @returns The trace result.
   */
  Traceline(start: Vector, end: Vector, options: ClientTraceOptions | null = null): GameTrace {
    const worldTrace: InternalTraceLike = clientCollision.traceStaticWorldLine(start, end);

    if (options === null || !options.includeEntities) {
      return internalTraceToGameTrace(worldTrace);
    }

    return internalTraceToGameTrace(traceClientEntities(start, end, worldTrace, options));
  }

  /**
   * Tell whether a client entity is in the PVS of the current view, even when it is not drawn.
   * Meant for effect sources that should not do any work while the player cannot see them. It
   * answers for the view of the previous frame, and true while there is no view yet.
   * @returns True when the player could see the entity from where they are.
   */
  IsInPVS(entity: ClientEdict): boolean {
    return clientRuntimeState.clientEntities.isPotentiallyVisible(entity);
  }

  /**
   * Find what contents the given point of the static world is in.
   * @returns The contents constant.
   */
  DetermineStaticWorldContents(origin: Vector): number {
    return clientCollision.pointContents(origin);
  }

  /**
   * Allocates a dynamic light for an entity, or takes over the one it already has; 0 for a light of no entity.
   * Set its `die` in `Time.local`.
   * @returns The dynamic light.
   */
  AllocateDynamicLight(entityId: number): ClientDynamicLight {
    return clientRuntimeState.clientEntities.allocateDynamicLight(entityId);
  }

  /**
   * Allocate a client-only entity (debris, gibs, shell casings, ...) with no server-tracked slot.
   * The `ClientGameAPI.GetClientEdictHandler()` result for `classname` drives it. Set its `model`,
   * `velocity` etc., place it with `setOrigin()`, then invoke `spawn()` when ready.
   * @param classname Classname used to look up the entity's handler.
   * @param options.persistent Whether the entity is captured by save games, defaulting to `true`.
   * Use `false` only for entities the server regenerates on every (re)connect.
   * @returns A new client-only entity.
   */
  SpawnClientEntity(classname: string, options: { readonly persistent?: boolean } = {}): ClientEdict {
    const clientEntities = clientRuntimeState.clientEntities;

    if (options.persistent ?? true) {
      return clientEntities.allocateSimulatedEntity(classname);
    }

    return clientEntities.allocateStaticEntity(classname);
  }

  /**
   * Spawn a rocket trail effect from start to end.
   */
  RocketTrail(start: Vector, end: Vector, type: number): void {
    Particles.RocketTrail(start, end, type);
  }

  /**
   * Place a decal in the world.
   */
  PlaceDecal(origin: Vector, normal: Vector, texture: GLTexture): void {
    Decals.PlaceDecal(origin, normal, texture);
  }

  /**
   * Gets a model the server precached, by its file name. A model the server precached while the map runs arrives a
   * little later than its announcement: code that can run before then asks {@link ClientEngineAPI.FindModel}.
   * @returns The model.
   * @throws HostError when the server did not precache it, or it has not loaded (yet).
   */
  GetModel(modelName: string): BaseModel {
    const model = this.FindModel(modelName);

    if (model !== null) {
      return model;
    }

    if (clientRuntimeState.modelNames.includes(modelName)) {
      throw new HostError(`ClientEngineAPI.GetModel: ${modelName} has not loaded, it is still loading or failed to load`);
    }

    throw new HostError(`ClientEngineAPI.GetModel: ${modelName} not precached`);
  }

  /**
   * Finds a model the server precached, by its file name.
   * @returns The model, `null` when the server did not precache it or it has not loaded (yet), as a model the server
   * precached while the map runs until it arrives.
   */
  FindModel(modelName: string): BaseModel | null {
    console.assert(typeof modelName === 'string', 'modelName must be a string');

    for (let index = 1; index < clientRuntimeState.model_precache.length; index++) {
      const model = clientRuntimeState.model_precache[index] ?? null;

      if (model !== null && model.name === modelName) {
        return model;
      }
    }

    return null;
  }

  /**
   * How long a sequence of a model plays, for effects that remove themselves when it is over.
   * @param modelName A model the server precached.
   * @param sequence The `sequence` of an entity that plays it (the `frame` for a Quake `.spr`, which has no
   * sequences), 0 for a model with a single one.
   * @returns Seconds, `Infinity` when the sequence repeats forever, 0 when it holds a single picture or pose and for a
   * model that has no sequences. See [Sprites](docs/sprites.md) and [Skeletal models](docs/skeletal-models.md).
   */
  GetSequenceDuration(modelName: string, sequence = 0): number {
    return this.GetModel(modelName).sequenceDuration(sequence);
  }

  /**
   * Finds a named sequence of a model, so a game does not depend on their order.
   * @param modelName A model the server precached.
   * @param name The name of the sequence in the model's file or settings file.
   * @returns The `sequence` that selects it, -1 when the model has no sequence of that name.
   */
  GetSequenceIndex(modelName: string, name: string): number {
    return this.GetModel(modelName).sequenceIndex(name);
  }

  /**
   * Finds a tag of a model, a named place on it such as the muzzle of a weapon or the hand of a monster. Every joint of
   * a skeletal model is one. See [Skeletal models](docs/skeletal-models.md#tags).
   * @param modelName A model the server precached.
   * @param tagName The name of the tag.
   * @returns The tag's index, -1 when the model has no tag of that name, and for a model that has no tags.
   */
  GetTagIndex(modelName: string, tagName: string): number {
    return this.GetModel(modelName).getTagIndex(tagName);
  }

  /**
   * Where a tag of an entity is in the world right now: its origin and angles as the entity is drawn this frame, the
   * pose interpolated like the model's vertices, so an effect placed there sits on the weapon, the hand or the muzzle
   * that is on the screen. The angles are in the convention of an entity's `angles`.
   * @param entity The entity.
   * @param tagName The name of the tag.
   * @param outOrigin Receives the world position.
   * @param outAngles Receives pitch, yaw and roll in degrees.
   * @returns `false` when the entity has no model with a tag of that name (only skeletal models have tags), and the outputs are untouched.
   */
  GetEntityTag(entity: ClientEdict, tagName: string, outOrigin: Vector, outAngles: Vector): boolean {
    return EntityTags.resolve(entity, tagName, outOrigin, outAngles);
  }

  /**
   * The entity that draws the first-person weapon, for what an entity is asked: its tags (`GetEntityTag`), its joints
   * (`SetEntityJointAngles`) and what to attach to (`ClientEdict.setAttachment` on an entity from `SpawnClientEntity`). An entity
   * attached to it is drawn with the weapon, in its narrower field of view and depth range, and only while the weapon is drawn.
   * The weapon is placed once the frame's view is calculated, so ask from `updateRefDef` or later in the frame; before that
   * the answer is the previous frame's.
   * @returns The entity, `null` while no map is loaded. Its `model`, `frame` and `sequence` follow the game's `viewmodel`: do not set them.
   */
  GetViewmodelEntity(): ClientEdict | null {
    return clientRuntimeState.viewmodelEntity;
  }

  /**
   * Turns a joint of an entity's skeletal model on top of its animation, for as long as the game keeps setting it (a spine that bends
   * with where a player looks). The rotation is in model space and about the joint's own origin; the joint's place stays, and what
   * hangs below it follows: the vertices skinned to it, the joints under it, and so every tag and every entity attached to them.
   * Set it every frame from the entity's handler, from values that are already interpolated (`lerp.angles`).
   * @param entity The entity.
   * @param jointName The joint's name in the model, which is the name of a tag.
   * @param angles Pitch, yaw and roll in degrees, in the convention of an entity's `angles`: a positive pitch lifts what points along
   * the model's X axis. All zero removes the rotation.
   * @returns `false` when the entity has no skeletal model or the model has no such joint, and nothing was changed.
   */
  SetEntityJointAngles(entity: ClientEdict, jointName: string, angles: Vector): boolean {
    const model = entity.model;

    if (!(model instanceof SkeletalModel)) {
      return false;
    }

    const joint = model.getTagIndex(jointName);

    if (joint < 0) {
      return false;
    }

    if (entity.jointAdjustments === null || entity.jointAdjustments.jointCount !== model.jointCount) {
      entity.jointAdjustments = new JointAdjustments(model.jointCount);
    }

    entity.jointAdjustments.setAngles(joint, angles);

    return true;
  }

  /**
   * Removes every rotation that `SetEntityJointAngles` put on an entity.
   * @param entity The entity.
   */
  ClearEntityJointAngles(entity: ClientEdict): void {
    entity.jointAdjustments = null;
  }

  /**
   * Chooses whether an entity's pitch tilts its whole body, as it does for every model by default. A game that bends joints with the
   * pitch (`SetEntityJointAngles`) turns it off, or the body would tilt as well. It applies to drawing, shadows and the
   * place of attached entities; `lerp.angles` still holds the pitch.
   * @param entity The entity.
   * @param pitchesBody `false` to keep the body upright.
   */
  SetEntityPitchesBody(entity: ClientEdict, pitchesBody: boolean): void {
    entity.bodyPitch = pitchesBody;
  }

  /**
   * Where the muzzle flash of an entity that has `EF_MUZZLEFLASH` goes, as the engine puts it: the entity's own `tag_flash`, else
   * the `tag_flash` of an entity attached to it (the weapon a player holds), as drawn this frame. A game that makes its own flash
   * light asks here, so that it sits at the barrel and not at a fixed offset.
   * @param entity The entity.
   * @param outOrigin Receives the world position.
   * @returns `false` when neither the entity nor anything attached to it has a `tag_flash`, and the output is untouched.
   */
  GetMuzzleFlashOrigin(entity: ClientEdict, outOrigin: Vector): boolean {
    return EntityTags.resolveMuzzleFlash(entity, outOrigin);
  }

  /**
   * Set the player movement configuration. This is used by the PMove code to determine how the player will move.
   */
  SetPmoveConfiguration(config: PmoveConfiguration): void {
    console.assert(config instanceof PmoveConfiguration, 'config must be an instance of PmoveConfiguration');

    clientPmove.configuration = config;
  }

  /**
   * The first-person view: where it is, what it looks at, the part of the screen it takes, and the engine's own
   * calculation of it for a game that calculates its own (`ClientGameInterface.calcView`).
   */
  readonly View = {
    /**
     * Where the view looks, as the player turns it (pitch, yaw and roll in degrees). Changes with every input frame.
     * @returns A copy.
     */
    get angles(): Vector {
      return clientRuntimeState.viewangles.copy();
    },

    /**
     * Where the eye is in the world, the origin of the first-person weapon as the last frame placed it.
     * @returns A copy.
     */
    get origin(): Vector {
      console.assert(clientRuntimeState.viewmodelEntity !== null, 'client view entity must exist when reading View.origin');

      return clientRuntimeState.viewmodelEntity!.origin.copy();
    },

    /**
     * What the eye is in: the contents of the leaf the view was in when the last frame was drawn. A game that
     * tints the view for liquid reads it from `startFrame()`; it lags the view by one frame.
     * @returns `CONTENT_EMPTY` before there is a view.
     */
    get contents(): content {
      return Visibility.viewContents;
    },

    /**
     * The entity the view is from, normally the local player's, as the server sets it (`svc.setview`).
     * @returns Its edict number.
     */
    get entityNum(): number {
      return clientRuntimeState.viewentity;
    },

    /**
     * The view size the player chose (`viewsize`, 30 to 120): 100 fills the screen above the status bar, 120 hides it.
     * @returns The value of `viewsize`.
     */
    get size(): number {
      return viewCvars.viewsize.value;
    },

    /**
     * The part of the screen the 3D view is drawn into, calculated again when the screen, `viewsize`, `fov` or the
     * intermission changes.
     * @returns A copy, in screen pixels.
     */
    get rect(): { x: number; y: number; width: number; height: number } {
      return {
        x: Camera.refdef.vrect.x,
        y: Camera.refdef.vrect.y,
        width: Camera.refdef.vrect.width,
        height: Camera.refdef.vrect.height,
      };
    },

    /**
     * Calculates the engine's own first-person view: the bob, the roll into a strafe, the damage kick, the idle
     * sway, the offsets and the smoothing of steps, with the cvars that tune them (`cl_bob*`, `v_kick*`,
     * `v_idlescale`, `scr_ofs*`). Call it from `calcView` and adjust the result, or leave it and write your own.
     * @param input What the view is calculated from, as `calcView` was given it.
     * @param result Where the eye and the weapon go; every member is written.
     */
    CalculateDefault(input: ViewInput, result: ViewResult): void {
      FirstPersonView.Calculate(input, result);
    },
  };

  /**
   * The screen (the canvas the game is drawn on).
   */
  readonly Screen = {
    /**
     * @returns The width in pixels.
     */
    get width(): number {
      return VID.width;
    },

    /**
     * @returns The height in pixels.
     */
    get height(): number {
      return VID.height;
    },

    /**
     * @returns Device pixels per CSS pixel.
     */
    get pixelRatio(): number {
      return VID.pixelRatio;
    },
  };

  /**
   * The client's three clocks, in seconds. A client entity's lifetime and an animation go by `local`, what the server
   * says happened by `game`.
   */
  readonly Time = {
    /**
     * The client's own clock: the page's real time, set at the start of every frame. It goes on between server
     * messages and while the game is paused. Client entities, dynamic lights (`die`) and effects count in it.
     * @returns Seconds.
     */
    get local(): number {
      return clientRuntimeState.time;
    },

    /**
     * The server's time of the newest message the client has, so it moves in steps of the server's frames. HUD timers
     * of what the server counts (a level's time, a round's end) count in it.
     * @returns Seconds.
     */
    get game(): number {
      return clientRuntimeState.clientMessages.mtime[0];
    },

    /**
     * How long the frame that is being drawn took, for what changes by a rate.
     * @returns Seconds.
     */
    get frame(): number {
      return Host.frametime;
    },
  };

  /**
   * The connection to a game and what the server told about it.
   */
  readonly Session = {
    /**
     * @returns True while fully connected to a server (local or remote).
     */
    get connected(): boolean {
      return clientStaticState.state === clientConnectionState.connected;
    },

    /**
     * Whether the server has paused the game.
     * @returns True while it is paused.
     */
    get paused(): boolean {
      return clientRuntimeState.paused;
    },

    /**
     * @returns True while this client runs the (listen) server it plays on.
     */
    get hosting(): boolean {
      return clientStaticState.serverController.state.active;
    },

    /**
     * How many players the server takes, the number of score slots (`GetScore`).
     * @returns 1 in single player.
     */
    get maxClients(): number {
      return clientRuntimeState.maxclients;
    },

    /**
     * The map's own name, its `message` key (such as "the Slipgate Complex"), not its file name.
     * @returns An empty string before the server told it.
     */
    get levelName(): string {
      return clientRuntimeState.levelname ?? '';
    },

    /**
     * The server's console variables that it shares with its clients (`Cvar.FLAG.SERVER`), kept up to date as they change.
     * @returns Key to value.
     */
    get serverInfo(): Record<string, string> {
      return clientStaticState.serverInfo;
    },

    /**
     * Authoritative world gravity strength, synced from the server's `sv_gravity` cvar --
     * the same value `ServerPhysics.addGravity()` scales by a per-entity
     * multiplier server-side (`entity.gravity`, default 1.0). Client-only physics should read
     * this instead of hardcoding a gravity value, applying its own multiplier the same way
     * (see `ClientEdict.gravity` and `ClientEntityPhysics`). Note `movevars.entgravity`
     * is the local player's own scale from `Pmove`'s player-movement fields, not a per-entity
     * value applicable to arbitrary client-only entities, so it is intentionally not folded in
     * here.
     * @returns Current world gravity.
     */
    get gravity(): number {
      return clientPmove.movevars.gravity;
    },

    /**
     * Which intermission is on: set by `svc.intermission`, `svc.finale` and `svc.cutscene`, or by the game
     * (`SetIntermission`), cleared on a new map.
     * @returns `intermissionMode.NONE` while there is none.
     */
    get intermission(): intermissionMode {
      return clientRuntimeState.intermission;
    },

    /**
     * Starts or ends an intermission the client game runs itself, such as one it starts from a client event of its
     * own instead of `svc.intermission`. The view fills the screen and the player cannot save while one is on.
     * @param mode `intermissionMode.NONE` ends it.
     */
    SetIntermission(mode: intermissionMode): void {
      clientRuntimeState.intermission = mode;
      Viewport.Invalidate();
    },

    /**
     * The score slot of a player: name, frags, colors, ping.
     * @param slot From 0 to `maxClients - 1`, the player's edict number minus one.
     * @returns The slot; its `isActive` is false while nobody is in it.
     */
    GetScore(slot: number): ScoreSlot {
      console.assert(slot >= 0 && slot < clientRuntimeState.scores.length, 'score slot out of range', slot);

      return clientRuntimeState.scores[slot];
    },
  };

  readonly Key = {
    /**
     * Get the string representation of a key binding, e.g. "+attack" -> "mouse1".
     * @returns The bound key string, or `null` when not found.
     */
    GetKeyForBinding(binding: string): string | null {
      return Key.BindingToString(binding);
    },

    /**
     * Get every key a command is bound to, e.g. "impulse 10" -> ["/", "e"]. For a text that names a key: the first one
     * is only the one with the lowest key code, not the one the player knows.
     * @returns The bound key strings, empty when there is none.
     */
    GetKeysForBinding(binding: string): string[] {
      return Key.BindingToStrings(binding);
    },
  };

  /**
   * Effects in the world that a game composes its own from, such as the impacts and explosions of its client events.
   * Each draws once, where it is told to; a dynamic light (`AllocateDynamicLight`) and a sound (`PlaySoundAt`) go with it.
   */
  readonly Effects = {
    /**
     * A small burst of particles that sink slowly and are gone within 0.6 s, as an impact throws up.
     * @param origin Where it bursts.
     * @param color A palette index; the particles take the 8 colors of its row (the index rounded down to a multiple of 8).
     * @param count How many particles.
     */
    ParticleBurst(origin: Vector, color: number, count: number): void {
      Particles.RunParticleEffect(origin, Vector.origin, color, count);
    },

    /**
     * A rocket's explosion: a large ball of fire-colored particles thrown out in every direction.
     */
    Explosion(origin: Vector): void {
      Particles.ParticleExplosion(origin);
    },

    /**
     * An explosion in palette colors of the game's choice, gone after 0.3 s.
     * @param origin Where it explodes.
     * @param colorStart The first palette index of the colors.
     * @param colorLength How many palette indices from `colorStart` on it uses.
     */
    ColorExplosion(origin: Vector, colorStart: number, colorLength: number): void {
      Particles.ParticleExplosion2(origin, colorStart, colorLength);
    },

    /**
     * A spawn's explosion (Quake's tarbaby): particles in the palette colors 66 to 72 and 150 to 156 that slow down
     * and last about a second.
     */
    BlobExplosion(origin: Vector): void {
      Particles.BlobExplosion(origin);
    },

    /**
     * A wide fountain of lava-colored particles rising around a point and falling back, for about two seconds.
     */
    LavaSplash(origin: Vector): void {
      Particles.LavaSplash(origin);
    },

    /**
     * A box of grey particles that fly apart for a fifth of a second, as at a teleporter's destination.
     */
    TeleportSplash(origin: Vector): void {
      Particles.TeleportSplash(origin);
    },

    /**
     * A beam from an entity to a point, drawn for 0.2 s as segments of a model 30 units apart, each with a light. A new
     * beam of the same entity replaces the last one, so sending one every 0.1 s keeps it on.
     * @param entityNum The entity the beam comes from (its edict number). The beam starts at its muzzle, when its
     * model or the weapon it holds has a `tag_flash`, else at `start`; the local player's own beam starts at its origin.
     * @param model The model of a segment, from `GetModel`: the server precaches it.
     * @param start Where the beam starts without a muzzle.
     * @param end Where it ends.
     */
    Beam(entityNum: number, model: BaseModel, start: Vector, end: Vector): void {
      clientRuntimeState.clientEntities.startBeam(entityNum, model, start, end);
    },
  };

  /**
   * Screen-space effects on the 3D scene, see `docs/post-process-effects.md`: a stack of entries per channel
   * that stays until it is replaced, and pulses that remove themselves.
   */
  readonly PostProcess = {
    /**
     * Replaces the stack of a channel.
     * @param stack The entries in the order they are applied.
     * @param options The channel (`'default'` when left out) and the seconds to cross-fade from its previous stack.
     */
    SetStack(stack: PostProcessStack, options?: PostProcessStackOptions): void {
      PostProcess.setStack(stack, options);
    },

    /**
     * Removes the stack of a channel at once. Pulses that are running end on their own.
     * @param channel The channel, every channel when left out.
     */
    ClearStack(channel?: string): void {
      PostProcess.clearStack(channel);
    },

    /**
     * Whether a stack is set and meant to stay, not counting pulses and entries that are fading out.
     * @param channel The channel, any channel when left out.
     * @returns True when there is such an entry.
     */
    HasStack(channel?: string): boolean {
      return PostProcess.hasStack(channel);
    },

    /**
     * Starts an entry that fades in, holds, fades out and is gone, for a damage flash or a power-up pulse. The
     * same `key` starts it over instead of stacking a second one.
     * @param descriptor The entry and its timing.
     * @param options The channel it is composed with.
     */
    Pulse(descriptor: PostProcessPulseDescriptor, options?: PostProcessPulseOptions): void {
      PostProcess.pulse(descriptor, options);
    },
  };

  /**
   * Menu registration and navigation, backed by the engine's menu stack (`source/engine/client/menu/`).
   * Widget classes are re-exported here so game code never has to import engine internals directly.
   */
  readonly Menu = {
    /**
     * Register a page under a name so it can later be opened by `Open`/`Push`/`Replace`.
     */
    RegisterPage(name: string, page: MenuPage): void {
      M.menuStack.register(name, page);
    },

    /**
     * Unregister a previously registered page.
     */
    UnregisterPage(name: string): void {
      M.menuStack.unregister(name);
    },

    /**
     * Declare which registered page is the root -- what `togglemenu`/Escape opens, and what
     * `Clear()`/an involuntary disconnect falls back to. Resolved by name, so re-registering
     * that name to a different page later keeps the root correct without calling this again.
     */
    SetRootPage(name: string): void {
      M.menuStack.setRootPage(name);
    },

    /**
     * Open a registered page as the pause menu, replacing whatever is currently shown.
     */
    Open(name: string): void {
      Key.destination = KeyDestination.menu;
      M.menuStack.push(name);
    },

    /**
     * Push a registered page on top of the current one. Assumes the menu is already open.
     */
    Push(name: string): void {
      M.menuStack.push(name);
    },

    /**
     * Pop the current page, revealing whatever was open before it (closing the menu entirely
     * if nothing is left).
     */
    Pop(): void {
      M.PopMenu();
    },

    /**
     * Pop pages until the stack is at most `depth` deep.
     */
    PopTo(depth: number): void {
      M.menuStack.popTo(depth);
    },

    /**
     * Pop down to a single page, leaving only the bottom of the stack.
     */
    PopToRoot(): void {
      M.menuStack.popToRoot();
    },

    /**
     * Replace the current page with a registered one, without growing the navigation stack.
     */
    Replace(name: string): void {
      M.menuStack.replace(name);
    },

    /**
     * Close the menu entirely, returning to the game (or console).
     */
    Close(): void {
      M.CloseMenu();
    },

    /**
     * Pop every page off the stack without changing `Key.destination` -- unlike `Close()`, this
     * doesn't return to the game/console, it just empties the navigation stack.
     */
    Clear(): void {
      M.menuStack.clear();
    },

    /**
     * Force the menu to close immediately and return control to the game, regardless of
     * connection state -- unlike `Close()`, which stays open while disconnected (nothing to
     * return to). Use this when the action itself is what's about to create a game to return
     * to, e.g. starting a new game from a disconnected menu.
     */
    ForceClose(): void {
      M.menuStack.clear();
      M.ReturnToGame();
    },

    /**
     * Toggle the drop-down console overlay.
     */
    ToggleConsole(): void {
      ConsoleOverlay.ToggleConsole_f();
    },

    /**
     * Quit immediately, skipping ClientHost.Quit_f()'s own confirmation gate -- for use after the
     * player already confirmed via a mod's own quit dialog.
     */
    ForceQuit(): void {
      ClientHost.ForceQuit();
    },

    /**
     * Start a new singleplayer game via the active mod's `StartGameInterface`
     * (`ClientGameConstructor.GetStartGameInterface`), or the engine's own default (`map start`)
     * if the mod didn't provide one.
     */
    StartSingleplayerGame(): void {
      M.StartSingleplayerGame();
    },

    /**
     * Start (host) a multiplayer game on `mapname` via the active mod's `StartGameInterface`
     * (`ClientGameConstructor.GetStartGameInterface`), or the engine's own default
     * (`map <mapname>`) if the mod didn't provide one.
     */
    StartMultiplayerGame(mapname: string): void {
      M.StartMultiplayerGame(mapname);
    },

    /**
     * Load a lump-based pic together with a color-translation texture built from its raw
     * palette indices, for `DrawPicTranslate` (e.g. a player-color preview). The palette/LMP
     * parsing stays engine-side since it's raw asset format handling, not menu content.
     * @returns The pic, with `.translate` populated.
     */
    LoadTranslatablePic(lumpName: string): Promise<MenuPic> {
      return M.LoadTranslatablePic(lumpName);
    },

    /**
     * Check whether the menu is open, optionally a specific registered page.
     * @returns True when the menu (or the named page) is currently shown.
     */
    IsOpen(name?: string): boolean {
      if (name === undefined) {
        return M.menuStack.current() !== null;
      }

      return M.menuStack.isShowing(name);
    },

    /**
     * @returns The current navigation stack depth.
     */
    Depth(): number {
      return M.menuStack.depth();
    },

    /**
     * @returns True when nothing is on the navigation stack.
     */
    IsEmpty(): boolean {
      return M.menuStack.isEmpty();
    },

    /**
     * The page one level below the current one on the stack, if any -- e.g. a dialog's own
     * `getBackdrop` wanting to draw whatever was open before it appeared.
     * @returns The previous page, or null if the current page is at (or below) the root.
     */
    GetPreviousPage(): MenuPage | null {
      return M.menuStack.getPreviousPage();
    },

    /**
     * Insert an item into a registered page, e.g. to extend a built-in screen from game code.
     */
    AddItem(pageName: string, item: MenuItem, index?: number): void {
      const page = M.menuStack.getPage(pageName);

      console.assert(page !== undefined, 'ClientEngineAPI.Menu.AddItem: unknown page', pageName);

      if (!page) {
        return;
      }

      if (index === undefined) {
        page.items.push(item);
      } else {
        page.items.splice(index, 0, item);
      }
    },

    /**
     * Remove a previously added item from a registered page.
     */
    RemoveItem(pageName: string, item: MenuItem): void {
      const page = M.menuStack.getPage(pageName);

      if (!page) {
        return;
      }

      const index = page.items.indexOf(item);

      if (index !== -1) {
        page.items.splice(index, 1);
      }
    },

    /**
     * Current mouse position in the current page's virtual menu-space coordinates (see
     * `MenuViewport`/`MenuPage.viewport`).
     * @returns The horizontal position.
     */
    get mouseX(): number {
      return M.mouseX;
    },

    /**
     * Current mouse position in the current page's virtual menu-space coordinates (see
     * `MenuViewport`/`MenuPage.viewport`).
     * @returns The vertical position.
     */
    get mouseY(): number {
      return M.mouseY;
    },

    /**
     * Convert a virtual-space point (in the current page's viewport) into a real screen pixel
     * position -- for a `customDraw` that needs to place a resolution-aware `DrawPic`/
     * `DrawString` call (see above; a different coordinate system from `Print`/`DrawPic` below)
     * at a virtual-space position.
     * @returns The equivalent real screen position.
     */
    ToScreenPosition(x: number, y: number): { x: number; y: number } {
      return M.ToScreenPosition(x, y);
    },

    /**
     * The current page's resolved virtual-to-real pixel scale, e.g. to size a resolution-aware
     * `DrawPic` call to match a virtual-space target width.
     * @returns The scale factor.
     */
    get viewportScale(): number {
      return M.viewportScale;
    },

    // Low-level drawing primitives every widget/layout draws with, re-exported so a page's
    // `customDraw`/`customHandleInput` (and a custom MenuItem's `customDraw`) can reproduce the
    // same look without reaching into engine internals. All operate in the current page's own
    // virtual coordinate space (see `MenuViewport`/`MenuPage.viewport`, classic 320x200 by
    // default) -- a different coordinate system from `DrawPic`/`DrawString` above, which are
    // resolution-aware absolute pixel offsets.

    Print(cx: number, cy: number, str: string): void {
      M.Print(cx, cy, str);
    },

    PrintWhite(cx: number, cy: number, str: string): void {
      M.PrintWhite(cx, cy, str);
    },

    DrawCharacter(cx: number, cy: number, num: number): void {
      M.DrawCharacter(cx, cy, num);
    },

    DrawPic(x: number, y: number, pic: MenuPic): void {
      M.DrawPic(x, y, pic);
    },

    DrawPicTranslate(x: number, y: number, pic: MenuPic, top: number, bottom: number): void {
      M.DrawPicTranslate(x, y, pic, top, bottom);
    },

    DrawTextBox(x: number, y: number, width: number, lines: number): void {
      M.DrawTextBox(x, y, width, lines);
    },

    DrawSlider(x: number, y: number, range: number): void {
      M.DrawSlider(x, y, range);
    },

    // Read on use: these classes are part of a module cycle with this one, so they are not there yet while this class is set up.
    get Action() {
      return Action;
    },
    get Label() {
      return Label;
    },
    get Slider() {
      return Slider;
    },
    get Toggle() {
      return Toggle;
    },
    get Textbox() {
      return Textbox;
    },
    get Spacer() {
      return Spacer;
    },
    get Image() {
      return Image;
    },
    get ColorPicker() {
      return ColorPicker;
    },
    get NumberInput() {
      return NumberInput;
    },
    get SaveSlotItem() {
      return SaveSlotItem;
    },
    get KeyBindItem() {
      return KeyBindItem;
    },
    get MenuPage() {
      return MenuPage;
    },
    get DialogPage() {
      return DialogPage;
    },
    get ListPage() {
      return ListPage;
    },
    get VerticalLayout() {
      return VerticalLayout;
    },
    get ImageBasedLayout() {
      return ImageBasedLayout;
    },
    get ListLayout() {
      return ListLayout;
    },
    get GridLayout() {
      return GridLayout;
    },
    get MenuViewport() {
      return MenuViewport;
    },
  };

  readonly Multiplayer = {
    /**
     * Fetch currently joinable sessions for this client's active game (mod) from the master
     * server. Throws if signaling is unavailable -- callers that can't assume it's configured
     * should check first or catch.
     * @returns Sessions matching the active game/mod.
     */
    ListSessions(): Promise<DiscoveredSession[]> {
      return SessionDiscovery.listSessions();
    },

    /**
     * Subscribes to live session updates for this client's active game (mod) over the master
     * server's real-time `/browser` channel. See {@link SessionDiscovery.subscribe}. The channel
     * ends when the page's engine shuts down, and the callbacks are not called after that.
     * @returns An unsubscribe function; safe to call more than once.
     */
    SubscribeSessions(
      onSessions: (sessions: DiscoveredSession[]) => void,
      onStatus?: (status: SessionDiscoveryStatus) => void,
    ): () => void {
      return SessionDiscovery.subscribe(onSessions, onStatus);
    },

    /**
     * Requests a fresh session snapshot over an already-open SubscribeSessions channel. See
     * {@link SessionDiscovery.requestRefresh}.
     */
    RequestSessionsRefresh(): void {
      SessionDiscovery.requestRefresh();
    },
  };

  /**
   * Voice chat: who can be heard, for a list on the HUD, and the player's microphone, for a menu. The settings are the
   * `cl_voip_*` variables, who hears whom is the server game's to say (`ServerGameInterface.getVoiceReach`). That the
   * microphone is being sent is shown by the engine.
   */
  readonly Voice = {
    /** @returns What the player can do with their microphone, and whether the others are sent what it hears. */
    get status(): voiceStatus {
      return VoiceChat.status;
    },

    /** @returns Why the player cannot talk, for the menu ("this browser cannot encode voice"); `null` when they can. */
    get unavailableReason(): string | null {
      return VoiceChat.unavailableReason;
    },

    /**
     * How loud the microphone is, on the scale of `cl_voip_vad_threshold`.
     * @returns 0 to 100, 0 while the microphone is closed.
     */
    get inputLevel(): number {
      return VoiceChat.inputLevel;
    },

    /**
     * Walks the players who can be heard right now. Left out are muted ones, and those whose voice the distance has taken
     * away: a list of them would give away who is around.
     * @returns The slot of each, for `Session.GetScore`. The player's own is among them only when the server sends their
     * voice back (`sv_voip_echo`).
     */
    IterateSpeakers(): Generator<number, void, void> {
      return VoiceChat.IterateSpeakers();
    },

    /**
     * Whether the player has muted another one.
     * @param slot The other one's slot.
     * @returns True when their voice is not played.
     */
    IsMuted(slot: number): boolean {
      return VoiceChat.IsMuted(slot);
    },

    /**
     * Mutes a player for this one only, until they leave the game.
     * @param slot Their slot.
     * @param muted Whether they are to be muted.
     */
    SetMuted(slot: number, muted: boolean): void {
      VoiceChat.SetMuted(slot, muted);
    },

    /**
     * Has the browser ask for the microphone now instead of when the player first talks. Nothing is sent.
     * @returns Whether the page may use it.
     */
    OpenMicrophone(): Promise<boolean> {
      return VoiceChat.OpenMicrophone();
    },

    /**
     * Finds the microphones to choose from, for `cl_voip_capturedevice`. Browsers leave out their names until the player
     * has allowed the page to use one.
     * @returns The microphones, empty where there can be none.
     */
    GetMicrophones(): Promise<VoiceMicrophone[]> {
      return VoiceChat.GetMicrophones();
    },
  };

  readonly SaveSlots = {
    /**
     * List save-slot metadata for the currently active game directory.
     * @returns Metadata for save slots `0..maxSlots - 1`.
     */
    List(maxSlots: number): SaveSlotInfo[] {
      return SaveSlotsService.list(maxSlots);
    },

    /**
     * Delete a save slot's data.
     */
    Delete(index: number): void {
      SaveSlotsService.delete(index);
    },
  };

  get eventBus(): GameEventBus<ClientGameEventMap> {
    return clientRuntimeState.eventBus;
  }

  /**
   * A second bus alongside `eventBus`, living for the whole game module's lifetime instead of
   * being wiped on every disconnect/reconnect -- see `ClientState.ts`'s `moduleEventBus` for which
   * events reach it (the same set as `eventBus`) and why.
   * @returns The module-lifetime event bus.
   */
  get moduleEventBus(): GameEventBus<ClientGameEventMap> {
    return CL.moduleEventBus;
  }
}
