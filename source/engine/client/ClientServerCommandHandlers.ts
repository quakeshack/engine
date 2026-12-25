import * as Protocol from '../network/Protocol.ts';
import * as Def from '../common/Def.ts';
import Cmd from '../common/Cmd.ts';
import Cvar from '../common/Cvar.ts';
import { HostError } from '../common/Errors.ts';
import { effect, intermissionMode } from '../../shared/Defs.ts';
import GameModule from '../common/GameModule.ts';
import { engineApi } from './PageServices.ts';
import { ModelScope } from '../common/Mod.ts';
import type { BrushModel } from '../common/model/BSP.ts';
import { registerClientDeserializer } from '../network/MSG.ts';
import { SoundMessage } from '../network/SoundMessage.ts';
import { DatagramAcks } from '../network/DatagramAcks.ts';
import { VoiceMessage } from '../network/VoiceMessage.ts';
import { ServerEdict } from '../server/Edict.ts';
import { eventBus } from '../common/EventBus.ts';
import type { BaseModel } from '../common/model/BaseModel.ts';
import { ScoreSlot, clientRuntimeState, clientStaticState } from './ClientState.ts';
import type { ClientEdict } from './ClientEntities.ts';
import type { SFX } from './Sound.ts';
import PostProcess from './renderer/postprocess/PostProcess.ts';
import Con from '../common/Console.ts';
import Mod from '../common/Mod.ts';
import clientCvars from './ClientCvars.ts';
import { clientPmove } from './ClientPhysics.ts';
import CL from './CL.ts';
import R from './R.ts';
import Particles from './renderer/effects/Particles.ts';
import Host from '../common/Host.ts';
import ClientHost from './ClientHost.ts';
import S from './Sound.ts';
import Viewport from './view/Viewport.ts';
import FirstPersonView from './view/FirstPersonView.ts';
import { net } from './PageServices.ts';
import VoiceChat from './voice/VoiceChat.ts';
import { ModelPrecacheFlags } from '../../shared/ModelPrecacheFlags.ts';
import { ModelPrecacheList } from '../network/ModelPrecacheList.ts';
import { PrecacheKind, PrecacheMessage } from '../network/PrecacheMessage.ts';

type ClientSignonState = 0 | 1 | 2 | 3 | 4;

// An edict reference on the wire is the number of the client's own copy of it.
registerClientDeserializer(ServerEdict, (): ClientEdict => clientRuntimeState.clientEntities.getEntity(net.message.readShort()) as ClientEdict);

/** Tracks entity updates during message parsing */
let entitiesReceived = 0;

/**
 * Detects unsupported Protocol 15 / WinQuake serverdata payloads.
 * @returns Whether the unread payload starts with a legacy Protocol 15 serverdata header.
 */
function isUnsupportedLegacyServerData(): boolean {
  const remainingBytes = net.message.cursize - net.message.readcount;

  if (remainingBytes < 4) {
    return false;
  }

  return new DataView(net.message.data, net.message.readcount, remainingBytes).getInt32(0, true) === 15;
}

/**
 * Stores a loaded precache slice while preserving Quake's sparse slot indexing.
 * @param {T[]} target Precache target array.
 * @param {number} startIndex First slot covered by the loaded slice.
 * @param {Array<T | null>} loaded Loaded values, where null leaves the slot empty.
 */
function storeLoadedSlice<T>(target: T[], startIndex: number, loaded: Array<T | null>): void {
  target.length = startIndex + loaded.length;

  for (let offset = 0; offset < loaded.length; offset++) {
    const value = loaded[offset];
    if (value !== null) {
      target[startIndex + offset] = value;
    }
  }
}

/** Marks the screen refdef as dirty for the next frame. */
function markRefdefDirty(): void {
  Viewport.Invalidate();
}

/**
 * Parses the serverdata payload and prepares the client for the new map.
 */
function parseServerData() {
  Con.DPrint('Serverdata packet received.\n');
  CL.ClearState();

  const version = net.message.readByte();

  if (version !== Protocol.version) {
    throw new HostError(`Server returned protocol version ${version}, not ${Protocol.version}\n`);
  }

  CL.connection.datagrams.restart(net.message.readUint16());

  Con.DPrint('Server is running a game module with ClientGameAPI provided.\n');

  const activeGameModule = GameModule.active;

  if (activeGameModule === null) {
    throw new HostError('Server is running a game module with client code provided,\nbut no matching client game module is loaded.\nTry clearing your cache and connect again.');
  }

  const name = net.message.readString();
  const author = net.message.readString();
  const serverVersion = [net.message.readByte(), net.message.readByte(), net.message.readByte()];

  const identification = activeGameModule.identification;

  if (identification.name !== name || identification.author !== author) {
    throw new HostError(`Cannot connect, game mismatch.\nThe server is running ${name}\nand you are running ${identification.name}.`);
  }

  if (!activeGameModule.ClientGameAPI.IsServerCompatible(serverVersion)) {
    throw new HostError(`Server (v${serverVersion.join('.')} ) is not compatible. You are running v${identification.version.join('.')}\nTry clearing your cache and connect again.`);
  }

  clientRuntimeState.gameAPI = new activeGameModule.ClientGameAPI(engineApi);
  clientRuntimeState.gameInitialized = false;

  clientRuntimeState.maxclients = net.message.readByte();
  if ((clientRuntimeState.maxclients <= 0) || (clientRuntimeState.maxclients > 32)) {
    throw new HostError('Bad maxclients (' + clientRuntimeState.maxclients + ') from server!');
  }

  clientRuntimeState.scores.length = 0;

  for (let i = 0; i < clientRuntimeState.maxclients; i++) {
    clientRuntimeState.scores[i] = new ScoreSlot(i);
  }

  clientRuntimeState.levelname = net.message.readString();

  Con.Print('\x02' + clientRuntimeState.levelname + '\n\n');

  CL.SetConnectingStep(15, 'Received server info');

  let str: string;
  const { names: model_precache, flags: modelPrecacheFlags } = ModelPrecacheList.read(net.message);
  let nummodels = model_precache.length;
  let numsounds: number;
  const sound_precache: string[] = [];
  for (numsounds = 1; ; numsounds++) {
    str = net.message.readString();
    if (str.length === 0) {
      break;
    }
    sound_precache[numsounds] = str;
  }

  const clientdataFields: string[] = [];

  while (true) {
    const fields = net.message.readString();
    if (fields === '') {
      break;
    }
    clientdataFields.push(fields);
  }

  clientRuntimeState.clientMessages.clientdataFields = clientdataFields;

  while (true) {
    const classname = net.message.readString();

    if (classname === '') {
      break;
    }

    const fields: string[] = [];

    while (true) {
      const field = net.message.readString();

      if (field === '') {
        break;
      }

      fields.push(field);
    }

    let bitsReader: 'readByte' | 'readShort' | 'readLong';

    console.assert(fields.length <= 32, 'entity fields must not have more than 32 fields');

    if (fields.length <= 8) {
      bitsReader = 'readByte';
    } else if (fields.length <= 16) {
      bitsReader = 'readShort';
    } else {
      bitsReader = 'readLong';
    }

    clientRuntimeState.clientEntityFields.push({ classname, fields, bitsReader });
  }

  CL.connection.processingServerDataState = 1;

  void (async () => {
    const models: BaseModel[] = [];
    const sounds: SFX[] = [];
    models.length = 1;
    sounds.length = 1;

    const worldModel = await Mod.ForNameAsync(model_precache[1], false, ModelScope.client);
    if (worldModel === null) {
      throw new HostError(`Failed to load world model ${model_precache[1]}`);
    }
    models[1] = worldModel;
    nummodels--;

    while (nummodels > 0) {
      const chunksize = Math.min(nummodels, 10);
      nummodels -= chunksize;

      CL.SetConnectingStep(25 + (models.length / model_precache.length) * 30, 'Loading models');
      const modelStart = models.length;
      const loadedModels = await Promise.all(model_precache.slice(modelStart, modelStart + chunksize).map((m, offset) => Mod.ForNameAsync(m, false, ModelScope.client, {
        collisionGeometry: false,
        sidecar: (modelPrecacheFlags[modelStart + offset] & ModelPrecacheFlags.noSidecar) === 0,
        playerColors: (modelPrecacheFlags[modelStart + offset] & ModelPrecacheFlags.playerColors) !== 0,
      })));
      storeLoadedSlice(models, modelStart, loadedModels);

      CL.SendCmd();
    }

    while (numsounds > 0) {
      const chunksize = Math.min(numsounds, 10);
      numsounds -= chunksize;
      CL.SetConnectingStep(55 + (sounds.length / sound_precache.length) * 30, 'Loading sounds');
      const soundStart = sounds.length;
      const loadedSounds = await Promise.all(sound_precache.slice(soundStart, soundStart + chunksize).map((s) => S.PrecacheSoundAsync(s)));
      storeLoadedSlice(sounds, soundStart, loadedSounds);

      CL.SendCmd();
    }

    return { models, sounds };
  })().then(({ models, sounds }) => {
    if (Host.isdown) {
      return;
    }

    clientRuntimeState.model_precache.length = 0;
    clientRuntimeState.sound_precache.length = 0;

    clientRuntimeState.model_precache.push(...models);
    clientRuntimeState.sound_precache.push(...sounds);

    // Known by name and hints, also where a load failed, so a repeat announcement during play is recognized.
    for (let index = 1; index < model_precache.length; index++) {
      clientRuntimeState.modelNames[index] = model_precache[index];
      clientRuntimeState.modelFlags[index] = modelPrecacheFlags[index];
    }

    CL.connection.processingServerDataState = 2;
    clientRuntimeState.worldmodel = clientRuntimeState.model_precache[1] as BrushModel;
    clientPmove.setWorldmodel(clientRuntimeState.worldmodel);
    const ent = clientRuntimeState.clientEntities.getEntity(0);
    ent.classname = 'worldspawn';
    ent.loadHandler();
    ent.model = clientRuntimeState.worldmodel;
    ent.spawn();
    CL.SetConnectingStep(85, 'Preparing map');
    CL.SendCmd();
    // Values that waited for the next map are in effect before the renderer sets it up, which reads some of them.
    Cvar.ApplyLatched();
    R.NewMap();
    CL.SendCmd();
    Host.noclip_anglehack = false;
    PostProcess.clearStack();
    if (clientRuntimeState.gameAPI) {
      clientRuntimeState.gameAPI.init();
      clientRuntimeState.gameInitialized = true;
      if (clientRuntimeState.loadClientData && clientRuntimeState.loadClientData[0]) {
        clientRuntimeState.gameAPI.loadGame(clientRuntimeState.loadClientData[0]);
      }
    }
    if (clientRuntimeState.loadClientData && Array.isArray(clientRuntimeState.loadClientData[1])) {
      Particles.DeserializeParticles(clientRuntimeState.loadClientData[1]);
    }
    if (clientRuntimeState.loadClientData && Array.isArray(clientRuntimeState.loadClientData[2])) {
      clientRuntimeState.clientEntities.deserialize(clientRuntimeState.loadClientData[2]);
    }
    clientRuntimeState.loadClientData = null;
  }).catch((error: unknown) => {
    // The player quit while the map was loading: the load went on without the renderer and failed for that alone.
    if (Host.isdown) {
      return;
    }

    throw error;
  });
}

/**
 * Parses a lightstyle definition.
 */
function parseLightstylePacket() {
  const index = net.message.readByte();
  if (index >= Def.limits.lightstyles) {
    throw new HostError('svc_lightstyle > MAX_LIGHTSTYLES');
  }

  clientRuntimeState.clientEntities.setLightstyle(index, net.message.readString());
}

/**
 * Parses a spatialized sound start request.
 */
function parseStartSoundPacket() {
  const sound = SoundMessage.readStart(net.message);
  const sfx = clientRuntimeState.sound_precache[sound.soundIndex];

  if (sfx) {
    S.StartSound(sound.entity, sound.channel, sfx, sound.origin, sound.volume / 255.0, sound.attenuation);
  }
}

/**
 * Parses a static entity definition.
 */
function parseStaticEntity() {
  const ent = clientRuntimeState.clientEntities.allocateStaticEntity(net.message.readString());
  const modelindex = net.message.readByte();
  ent.modelindex = modelindex;
  ent.model = clientRuntimeState.model_precache[modelindex] || null;
  ent.syncbase = ent.model?.random ? Math.random() : 0.0;
  ent.frame = net.message.readByte();
  ent.colormap = net.message.readByte();
  ent.skinnum = net.message.readByte();
  ent.effects = net.message.readByte();
  ent.alpha = net.message.readByte() / 255.0;
  ent.solid = net.message.readByte();

  readSequenceBlock(ent);

  ent.angles.set(net.message.readAngleVector());
  ent.setOrigin(net.message.readCoordVector());
  ent.spawn();
}

/**
 * Parses a static ambient sound definition.
 */
function parseStaticSound() {
  const org = net.message.readCoordVector();
  const soundId = net.message.readByte();
  const vol = net.message.readByte();
  const attn = net.message.readByte();
  const sound = clientRuntimeState.sound_precache[soundId];
  if (sound) {
    S.StaticSound(sound, org, vol / 255.0, attn);
  }
}

/**
 * Applies server cvar updates.
 */
function parseServerCvars() {
  let count = net.message.readByte();

  while (count-- > 0) {
    const name = net.message.readString();
    const value = net.message.readString();

    clientStaticState.serverInfo[name] = value;

    // the movement variables prediction uses are server cvars like any other
    clientPmove.movevars.setFromCvar(name, value);

    if (clientStaticState.signon === 4) {
      if (clientRuntimeState.maxclients > 1) { // don’t bother printing cvar changes in single player
        Con.Print(`"${name}" changed to "${value}"\n`);
      }
      eventBus.publish('client.server-info.updated', name, value);
    }

    // reset cheat cvars when sv_cheats is turned off
    if (name === 'sv_cheats' && value === '0') {
      CL.ResetCheatCvars();
    }
  }
}

/**
 * Reads the sequence block of an entity update or a static entity: a byte that names the fields that follow. An
 * `animtime` the block does not carry leaves the one the client stamped when the model or the sequence changed.
 * @param entity The entity the block belongs to.
 */
function readSequenceBlock(entity: ClientEdict): void {
  const fields = net.message.readByte();

  if (fields & Protocol.sequenceField.sequence) {
    entity.sequence = net.message.readShort();
  }

  if (fields & Protocol.sequenceField.animtime) {
    entity.animtime = net.message.readFloat();
  }

  if (fields & Protocol.sequenceField.framerate) {
    entity.framerate = net.message.readFloat();
  }
}

/**
 * Reads the game's own fields of an entity update. They are left out when the entity is not of the class they belong to:
 * the update that made it one was lost, and the server sends it again with all of them.
 * @param entity The entity the update is for.
 */
function readGameFields(entity: ClientEdict): void {
  const classIndex = net.message.readByte();
  const definition = clientRuntimeState.clientEntityFields[classIndex];

  if (definition === undefined) {
    throw new HostError(`CL.ParseServerMessage: game fields of an unknown class ${classIndex}`);
  }

  // TODO: allocates an array for every update of an entity with game fields; measure before changing it
  // (docs/frame-profiling.md)
  const { classname, fields, bitsReader } = definition;
  const fieldbits = net.message[bitsReader]();
  const values = net.message.readSerializablesOnClient();

  if (entity.classname !== classname) {
    return;
  }

  let counter = 0;

  for (let i = 0; i < fields.length; i++) {
    if ((fieldbits & (1 << i)) !== 0) {
      entity.extended[fields[i]] = values[counter++];
    }
  }
}

/**
 * Applies entity deltas for the current frame.
 */
function parsePacketEntities() {
  while (true) {
    const edictNum = net.message.readUint16();

    if (edictNum === 0) {
      break;
    }

    const clent = clientRuntimeState.clientEntities.getEntity(edictNum);

    const bits = net.message.readUint32();

    if (bits & Protocol.u.classname) {
      // Whatever had the number before is gone, also when the update that said so was lost.
      clent.freeEdict();
      clent.classname = net.message.readString();
      clent.loadHandler();
      clent.spawn();
    }

    if (bits & Protocol.u.free) {
      clent.free = net.message.readByte() !== 0;
    }

    if (bits & Protocol.u.frame) {
      clent.framePrevious = clent.frame;
      clent.frame = net.message.readByte();
    }

    if (bits & Protocol.u.model) {
      const modelindex = net.message.readByte();
      clent.modelindex = modelindex;
      clent.model = clientRuntimeState.model_precache[modelindex] || null;

      clent.framePrevious = null;
      clent.frameTime = 0.0;

      if (clent.model) {
        clent.syncbase = clent.model.random ? Math.random() : 0.0;
      }
    }

    if (bits & Protocol.u.colormap) {
      clent.colormap = net.message.readByte();
    }

    if (bits & Protocol.u.skin) {
      clent.skinnum = net.message.readByte();
    }

    if (bits & Protocol.u.effects) {
      const effects = net.message.readByte();

      if ((effects & effect.EF_MUZZLEFLASH) !== 0 && (clent.effects & effect.EF_MUZZLEFLASH) === 0) {
        clent.muzzleFlashCount++;
        clent.muzzleFlashTime = clientRuntimeState.time;
      }

      clent.effects = effects;
      clent.alpha = net.message.readByte() / 255.0;
    }

    if (bits & Protocol.u.solid) {
      clent.solid = net.message.readByte();
    }

    const origin = clent.msg_origins[0];
    const angles = clent.msg_angles[0];
    const velocity = clent.msg_velocity[0];

    for (let i = 0; i < 3; i++) {
      if (bits & (Protocol.u.origin1 << i)) {
        origin[i] = net.message.readCoord();
      }

      if (bits & (Protocol.u.angle1 << i)) {
        angles[i] = net.message.readAngle();
        velocity[i] = net.message.readCoord();
      }
    }

    if (bits & Protocol.u.size) {
      clent.maxs.set(net.message.readCoordVector());
      clent.mins.set(net.message.readCoordVector());
    }

    if (bits & Protocol.u.sequence) {
      readSequenceBlock(clent);
    }

    if (bits & Protocol.u.attachment) {
      const parentNumber = net.message.readUint16();
      const tag = net.message.readShort();

      clent.attachmentParent = parentNumber === 0 ? null : clientRuntimeState.clientEntities.getEntity(parentNumber);
      clent.attachmentTag = tag;
      clent.attachmentTagName = null;
      clent.attachmentResolved = false;
    }

    if (bits & Protocol.u.nextthink) {
      clent.lerpEndTime = clientRuntimeState.clientMessages.mtime[0] + net.message.readByte() / 255.0;
    }

    if (bits & Protocol.u.gameFields) {
      readGameFields(clent);
    }

    const time = clientRuntimeState.clientMessages.mtime[0];

    if (clent.lerpEndTime > time) {
      if (!clent.msg_origins[0].equals(clent.origin)) {
        clent.originTime = time;
        clent.originPrevious.set(clent.origin);
      }

      if (!clent.msg_angles[0].equals(clent.angles)) {
        clent.anglesTime = time;
        clent.anglesPrevious.set(clent.angles);
      }

      if (!clent.msg_velocity[0].equals(clent.velocity)) {
        clent.velocityTime = time;
        clent.velocityPrevious.set(clent.velocity);
      }

      if (bits & Protocol.u.frame) {
        clent.frameTime = time;
      }
    }

    clent.updatecount++;

    clent.msg_origins[1].set(clent.msg_origins[0]);
    clent.msg_angles[1].set(clent.msg_angles[0]);
    clent.msg_velocity[1].set(clent.msg_velocity[0]);

    if (clent.free) {
      clent.freeEdict();
    }
  }
}

/**
 * Handles svc_nop – intentionally does nothing.
 */
function handleNop() { }

/**
 * Notes the sequence of the datagram this message is, for the next acknowledgement. `parseServerMessage` refused a late one.
 */
function handleDatagram() {
  CL.connection.datagrams.take(DatagramAcks.readHeader(net.message));
}

/**
 * Handles svc_time by forwarding to the high-level parser.
 */
function handleTime() {
  clientRuntimeState.clientMessages.parseTime();
}

/**
 * Handles svc_clientdata and populates the incremental client snapshot.
 */
function handleClientData() {
  clientRuntimeState.clientMessages.parseClient();
}

/**
 * Validates the negotiated protocol version and aborts if mismatched.
 */
function handleVersion() {
  const protocol = net.message.readLong();
  if (protocol !== Protocol.version) {
    throw new HostError(`CL.ParseServerMessage: Server is protocol ${protocol} instead of ${Protocol.version}\n`);
  }
}

/**
 * Processes svc_disconnect by surfacing the server-supplied message.
 */
function handleDisconnect() {
  ClientHost.EndGame(`Server disconnected: ${net.message.readString()}`);
}

/**
 * Routes svc_print text through the console.
 */
function handlePrint() {
  Con.Print(net.message.readString());
}

/**
 * Hands server-sent center print text to the game, which draws it (`client.center-print`), and mirrors it to the console.
 */
function handleCenterPrint() {
  const string = net.message.readString();
  eventBus.publish('client.center-print', string);
  // TODO: the legacy color code is the only way to print a line without a notify line; id1's HUD does the same
  Con.Print(`\x03${string}\n`);
}

/**
 * Handles chat payloads and appends them to the client chat log.
 */
function handleChatMessage() {
  CL.AppendChatMessage(net.message.readString(), net.message.readString(), net.message.readByte() === 1);
}

/**
 * Concatenates svc_stufftext into the pending console buffer, except for lines about the voice chat: whether the microphone
 * is open is the player's to say. Any mention counts, since `bind` and `alias` can hide a command until the player presses a key.
 */
function handleStuffText() {
  // a line may have begun in an earlier message
  const lineStart = Cmd.text.lastIndexOf('\n') + 1;
  const lines = `${Cmd.text.substring(lineStart)}${net.message.readString()}`.split('\n');
  const allowed = lines.map((line) => (line.toLowerCase().includes('voip') ? '' : line));

  if (lines.some((line, index) => line !== allowed[index])) {
    Con.PrintWarning('The server tried to change your voice chat, which only you can.\n');
  }

  Cmd.text = `${Cmd.text.substring(0, lineStart)}${allowed.join('\n')}`;
}

/**
 * Delegates svc_damage to the view module so it can spawn impacts.
 */
function handleDamage() {
  const armor = net.message.readByte();
  const blood = net.message.readByte();
  const origin = net.message.readCoordVector();
  FirstPersonView.ApplyDamage(armor, blood, origin);
}

/**
 * Parses svc_serverdata and reinitializes renderer state.
 */
function handleServerData() {
  markRefdefDirty();

  if (isUnsupportedLegacyServerData()) {
    throw new HostError('Protocol 15 / WinQuake serverdata is no longer supported.');
  }

  parseServerData();
}

/**
 * Processes map transitions and resets client signon state.
 */
function handleChangeLevel() {
  const mapname = net.message.readString();
  CL.SetConnectingStep(5, 'Changing level to ' + mapname);
  clientStaticState.signon = 0;
  clientStaticState.changelevel = true;
}

/**
 * Updates the authoritative view angles of the local player.
 */
function handleSetAngle() {
  const serial = net.message.readByte();
  const angles = net.message.readAngleVector();

  // The server repeats it until it knows that it arrived; the player may have looked elsewhere since.
  if (serial === clientRuntimeState.turnSerial) {
    return;
  }

  clientRuntimeState.turnSerial = serial;
  clientRuntimeState.viewangles.set(angles);
}

/**
 * Selects the entity the client should render from.
 */
function handleSetView() {
  clientRuntimeState.viewentity = net.message.readShort();
}

/**
 * Updates lightstyle definitions used for dynamic lighting.
 */
function handleLightStyle() {
  parseLightstylePacket();
}

/**
 * Triggers spatialized sounds for the given entity/channel tuple.
 */
function handleSound() {
  parseStartSoundPacket();
}

/**
 * Stops a currently playing sound for an entity/channel pair.
 */
function handleStopSound() {
  const { entity, channel } = SoundMessage.readStop(net.message);
  S.StopSound(entity, channel);
}

/**
 * A model or sound the server precached while its map runs.
 */
function handlePrecache() {
  const precache = PrecacheMessage.read(net.message);

  switch (precache.kind) {
    case PrecacheKind.sound:
      loadPrecachedSound(precache.index, precache.name);
      break;
    case PrecacheKind.model:
      loadPrecachedModel(precache.index, precache.name, precache.flags);
      break;
    default:
      break;
  }
}

/**
 * Loads a model the server precached during play without holding up the messages after it; the entities that already
 * have its index (their updates come unreliably, ahead of this message) get it once it has loaded, until then they show
 * no model. A load that finishes after the map changed or the client left is dropped. An announcement the client
 * already has, loaded or loading, changes nothing; one with other hints loads the model again, and the entities keep
 * the old one until the new one is there.
 */
function loadPrecachedModel(index: number, name: string, flags: ModelPrecacheFlags) {
  const state = clientRuntimeState;

  if (state.modelNames[index] === name && state.modelFlags[index] === flags
    && ((state.model_precache[index] ?? null) !== null || (state.modelLoads[index] ?? null) !== null)) {
    return;
  }

  const previous = state.modelNames[index] === name ? state.model_precache[index] ?? null : null;

  state.modelNames[index] = name;
  state.modelFlags[index] = flags;
  state.model_precache[index] = previous;

  const loading = Mod.ForNameAsync(name, false, ModelScope.client, {
    collisionGeometry: false,
    sidecar: (flags & ModelPrecacheFlags.noSidecar) === 0,
    playerColors: (flags & ModelPrecacheFlags.playerColors) !== 0,
  });

  state.modelLoads[index] = loading;

  void loading.then((model) => {
    if (state.modelLoads[index] !== loading) {
      return;
    }

    state.modelLoads[index] = null;

    if (model === null) {
      Con.PrintWarning(`Could not load ${name}, precached by the server during play\n`);
      return;
    }

    if (!R.PrepareModel(model)) {
      Con.PrintWarning(`Cannot draw ${name}: a brush model has to be precached while the map loads\n`);
      return;
    }

    state.model_precache[index] = model;
    state.clientEntities.assignLateModel(index, model, previous);
    Con.DPrint(`CL.ParseServerMessage: model ${name} precached during play has loaded on slot ${index}\n`);
  }, (error: unknown) => {
    if (state.modelLoads[index] === loading) {
      state.modelLoads[index] = null;
    }

    Con.PrintWarning(`Could not load ${name}, precached by the server during play: ${error instanceof Error ? error.message : String(error)}\n`);
  });
}

/**
 * Puts a sound into its slot. `S.StartSound` waits for a sound that is still loading.
 */
function loadPrecachedSound(index: number, name: string) {
  const sound = S.PrecacheSound(name);

  if (sound === null) {
    return;
  }

  clientRuntimeState.sound_precache[index] = sound;
  Con.DPrint(`CL.ParseServerMessage: load sound "${sound.name}" (${sound.state}) on slot ${index}\n`);
}

/**
 * Mirrors scoreboard name updates and broadcasts change events.
 */
function handleUpdateName() {
  const slot = net.message.readByte();
  if (slot >= clientRuntimeState.maxclients) {
    throw new HostError('CL.ParseServerMessage: svc_updatename > MAX_SCOREBOARD');
  }
  const newName = net.message.readString();
  if (clientRuntimeState.scores[slot].name !== '' && newName !== '' && newName !== clientRuntimeState.scores[slot].name) {
    Con.Print(`${clientRuntimeState.scores[slot].name} renamed to ${newName}\n`);
    eventBus.publish('client.players.name-changed', slot, clientRuntimeState.scores[slot].name, newName);
  }
  clientRuntimeState.scores[slot].name = newName;
}

/**
 * Updates frag counts for a player and notifies listeners.
 */
function handleUpdateFrags() {
  const slot = net.message.readByte();
  if (slot >= clientRuntimeState.maxclients) {
    throw new HostError('CL.ParseServerMessage: svc_updatefrags > MAX_SCOREBOARD');
  }
  clientRuntimeState.scores[slot].frags = net.message.readShort();
  eventBus.publish('client.players.frags-updated', slot, clientRuntimeState.scores[slot].frags);
}

/**
 * Updates color indices for a player and notifies listeners.
 */
function handleUpdateColors() {
  const slot = net.message.readByte();
  if (slot >= clientRuntimeState.maxclients) {
    throw new HostError('CL.ParseServerMessage: svc_updatecolors > MAX_SCOREBOARD');
  }
  clientRuntimeState.scores[slot].colors = net.message.readByte();
  eventBus.publish('client.players.colors-updated', slot, clientRuntimeState.scores[slot].colors);
}

/**
 * Updates ping information for a player.
 */
function handleUpdatePings() {
  const slot = net.message.readByte();
  if (slot >= clientRuntimeState.maxclients) {
    throw new HostError('CL.ParseServerMessage: svc_updatepings > MAX_SCOREBOARD');
  }
  clientRuntimeState.scores[slot].ping = net.message.readShort() / 10;
}

/**
 * Spawns particle effects from svc_particle payloads.
 */
function handleParticle() {
  const org = net.message.readCoordVector();
  const dir = net.message.readCoordVector();
  const msgcount = net.message.readByte();
  const color = net.message.readByte();
  if (msgcount === 255) {
    Particles.ParticleExplosion(org);
  } else {
    Particles.RunParticleEffect(org, dir, color, msgcount);
  }
}

/**
 * Placeholder for svc_spawnbaseline which is not implemented yet.
 */
function handleSpawnBaseline() {
  console.assert(false, 'spawnbaseline is not implemented');
}

/**
 * Adds a static entity to the scene.
 */
function handleSpawnStatic() {
  parseStaticEntity();
}

/**
 * Toggles the paused state and publishes pause events.
 */
function handleSetPause() {
  clientRuntimeState.paused = net.message.readByte() !== 0;
  if (clientRuntimeState.paused) {
    eventBus.publish('client.paused');
  } else {
    eventBus.publish('client.unpaused');
  }
}

/**
 * Tracks the server signon phase and advances the handshake.
 */
function handleSignonNum() {
  const signon = net.message.readByte();
  if (signon <= clientStaticState.signon) {
    throw new HostError('Received signon ' + signon + ' when at ' + clientStaticState.signon);
  }
  console.assert(signon >= 0 && signon <= 4, 'signon must be in range 0-4');
  clientStaticState.signon = signon as ClientSignonState;
  Con.DPrint(`Received signon ${signon}\n`);
  CL.SignonReply();
}

/**
 * Queues a static ambient sound.
 */
function handleSpawnStaticSound() {
  parseStaticSound();
}

/**
 * Starts or overrides the current CD track.
 */
function handleCdTrack() {
  clientRuntimeState.cdtrack = net.message.readByte();
  net.message.readByte(); // unused (usually always the same as cdtrack)

  if ((clientStaticState.demoplayback || clientStaticState.demorecording) && clientStaticState.forcetrack !== -1) {
    eventBus.publish('client.cdtrack', clientStaticState.forcetrack);
  } else {
    eventBus.publish('client.cdtrack', clientRuntimeState.cdtrack);
  }
}

/**
 * Enters the intermission state.
 */
function handleIntermission() {
  clientRuntimeState.intermission = intermissionMode.MAP_EXIT;
  markRefdefDirty();
}

/**
 * Displays the finale text block.
 */
function handleFinale() {
  clientRuntimeState.intermission = intermissionMode.FINALE;
  markRefdefDirty();
  eventBus.publish('client.center-print', net.message.readString());
}

/**
 * Plays a cutscene by showing a center print.
 */
function handleCutscene() {
  clientRuntimeState.intermission = intermissionMode.CUTSCENE;
  markRefdefDirty();
  eventBus.publish('client.center-print', net.message.readString());
}

/**
 * Updates player-specific interpolation data.
 */
function handlePlayerInfo() {
  clientRuntimeState.clientMessages.parsePlayer();
}

/**
 * Applies delta compressed packet entities.
 */
function handleDeltaPacketEntities() {
  entitiesReceived++;
  parsePacketEntities();
}

/**
 * Applies server-sent configuration variables.
 */
function handleCvar() {
  parseServerCvars();
}

/**
 * Passes custom client events to the game API.
 */
function handleClientEvent() {
  console.assert(clientRuntimeState.gameAPI !== null, 'ClientGameAPI required');
  clientRuntimeState.clientMessages.parseClientEvent();
}

/**
 * Takes a packet of somebody's voice.
 */
function handleVoiceChat() {
  const packet = VoiceMessage.readFromServer(net.message);

  if (packet === null) {
    throw new HostError('CL.ParseServerMessage: malformed voice message');
  }

  VoiceChat.Receive(packet);
}

/**
 * Updates portal state.
 */
function handleSetPortalState() {
  const portalNum = net.message.readShort();
  const open = net.message.readByte() !== 0;
  const worldmodel = clientRuntimeState.worldmodel;
  console.assert(worldmodel !== null, 'worldmodel must be available before changing portal state');
  if (worldmodel === null) {
    return;
  }
  worldmodel.areaPortals.setPortalState(portalNum, open);
}

const serverCommandHandlers: Partial<Record<number, () => void>> = {
  [Protocol.svc.nop]: handleNop,
  [Protocol.svc.datagram]: handleDatagram,
  [Protocol.svc.time]: handleTime,
  [Protocol.svc.clientdata]: handleClientData,
  [Protocol.svc.version]: handleVersion,
  [Protocol.svc.disconnect]: handleDisconnect,
  [Protocol.svc.print]: handlePrint,
  [Protocol.svc.centerprint]: handleCenterPrint,
  [Protocol.svc.chatmsg]: handleChatMessage,
  [Protocol.svc.stufftext]: handleStuffText,
  [Protocol.svc.damage]: handleDamage,
  [Protocol.svc.serverdata]: handleServerData,
  [Protocol.svc.changelevel]: handleChangeLevel,
  [Protocol.svc.setangle]: handleSetAngle,
  [Protocol.svc.setview]: handleSetView,
  [Protocol.svc.lightstyle]: handleLightStyle,
  [Protocol.svc.sound]: handleSound,
  [Protocol.svc.stopsound]: handleStopSound,
  [Protocol.svc.precache]: handlePrecache,
  [Protocol.svc.updatename]: handleUpdateName,
  [Protocol.svc.updatefrags]: handleUpdateFrags,
  [Protocol.svc.updatecolors]: handleUpdateColors,
  [Protocol.svc.updatepings]: handleUpdatePings,
  [Protocol.svc.particle]: handleParticle,
  [Protocol.svc.spawnbaseline]: handleSpawnBaseline,
  [Protocol.svc.spawnstatic]: handleSpawnStatic,
  [Protocol.svc.setpause]: handleSetPause,
  [Protocol.svc.signonnum]: handleSignonNum,
  [Protocol.svc.spawnstaticsound]: handleSpawnStaticSound,
  [Protocol.svc.cdtrack]: handleCdTrack,
  [Protocol.svc.intermission]: handleIntermission,
  [Protocol.svc.finale]: handleFinale,
  [Protocol.svc.cutscene]: handleCutscene,
  [Protocol.svc.playerinfo]: handlePlayerInfo,
  [Protocol.svc.deltapacketentities]: handleDeltaPacketEntities,
  [Protocol.svc.cvar]: handleCvar,
  [Protocol.svc.clientevent]: handleClientEvent,
  [Protocol.svc.setportalstate]: handleSetPortalState,
  [Protocol.svc.voicechat]: handleVoiceChat,
};

/** The name of each server message by its number, for `cl_shownet 2` and the last messages printed after an error. */
const serverMessageNames: readonly (string | undefined)[] = nameServerMessages();

/**
 * Indexes the names of `Protocol.svc` by number.
 * @returns A sparse array, a number no message has is `undefined`.
 */
function nameServerMessages(): (string | undefined)[] {
  const names: (string | undefined)[] = [];

  for (const [name, command] of Object.entries(Protocol.svc)) {
    names[command] = name;
  }

  return names;
}

/**
 * Looks whether a message is a datagram that a newer one overtook, or one of the last map. The message is read from its
 * start afterwards.
 * @returns True when nothing of it may be applied.
 */
function isLateDatagram(): boolean {
  const isLate = net.message.readByte() === Protocol.svc.datagram
    && CL.connection.datagrams.isLate(DatagramAcks.readHeader(net.message));

  net.message.beginReading();

  return isLate;
}

/**
 * Dispatches one in-flight server message through dedicated opcode handlers. A datagram that comes late is dropped whole.
 * A message that starts a map load is paused after its lists, and the rest is read when the load is done.
 */
export function parseServerMessage() {
  if (clientCvars.shownet.value === 1) {
    Con.Print('NET: ' + net.message.cursize + ' bytes\n');
  }

  if (CL.connection.processingServerDataState === 1) {
    return;
  }

  entitiesReceived = 0;

  if (CL.connection.processingServerDataState === 3) {
    CL.connection.processingServerDataState = 0;
    CL.connection.resumeMessage();
  } else {
    net.message.beginReading();

    if (isLateDatagram()) {
      return;
    }

    CL.connection.lastServerMessages.length = 0;
  }

  const messages: string[] = [];

  while (clientStaticState.state > Def.clientConnectionState.disconnected) {
    if (CL.connection.processingServerDataState > 0) {
      CL.connection.pauseMessage();
      break;
    }

    if (net.message.badread) {
      CL.PrintLastServerMessages();
      throw new HostError('CL.ParseServerMessage: Bad server message');
    }

    const cmd = net.message.readByte();

    if (cmd === -1) {
      break;
    }

    const command = serverMessageNames[cmd];

    if (command === undefined) {
      CL.PrintLastServerMessages();
      throw new HostError(`CL.ParseServerMessage: Unknown server message ${cmd}`);
    }

    if (clientCvars.shownet.value === 2) {
      messages.push(command);
    }

    CL.connection.lastServerMessages.push(command);
    if (CL.connection.lastServerMessages.length > 10) {
      CL.connection.lastServerMessages.shift();
    }

    const handler = serverCommandHandlers[cmd];

    if (handler) {
      handler();
      continue;
    }

    CL.connection.lastServerMessages.pop();
    CL.PrintLastServerMessages();
    throw new HostError('CL.ParseServerMessage: Illegible server message\n');
  }

  if (entitiesReceived > 0) {
    if (clientStaticState.signon === 3) {
      clientStaticState.signon = 4;
      CL.SignonReply();
    }
  }

  if (clientCvars.shownet.value === 2) {
    Con.Print(`net: (${net.message.cursize}) ${messages.join(', ')}\n`);
  }
}

export {
  handleNop,
  handleTime,
  handlePrint,
  handleCenterPrint,
  handleStuffText,
  handleSetView,
  handleLightStyle,
  handleStopSound,
  handleUpdateName,
  handleUpdateFrags,
  handleUpdateColors,
  handleSetPause,
  handleSignonNum,
  handleCdTrack,
  handleIntermission,
  handleFinale,
  handleCutscene,
};
