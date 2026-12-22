import Vector from '../../../../shared/Vector.ts';
import { eventBus } from '../../../common/EventBus.ts';
import type { BaseModel } from '../../../common/model/BaseModel.ts';
import type { SkeletalMaterial, SkeletalMeshData, SkeletalModel } from '../../../common/model/SkeletalModel.ts';
import type { ClientEdict } from '../../ClientEntities.ts';
import { clientRuntimeState } from '../../ClientState.ts';
import GL, { ATTRIB_LOCATIONS, type GLProgramInfo } from '../../GL.ts';
import EntityLighting from '../lighting/EntityLighting.ts';
import EnvProbes from '../lighting/EnvProbes.ts';
import ShadowMap from '../lighting/ShadowMap.ts';
import { getEntityBloomEmissiveScale } from '../postprocess/BloomEffect.ts';
import DefaultTextures from '../resources/DefaultTextures.ts';
import rendererCvars from '../resources/RendererCvars.ts';
import Camera from '../scene/Camera.ts';
import RenderStats from '../scene/RenderStats.ts';
import { ModelRenderer, type ShadowRenderContext } from './ModelRenderer.ts';
import { PlayerColors } from './PlayerColors.ts';
import { SkeletalPoses } from './SkeletalPoses.ts';

let gl: WebGL2RenderingContext = null!;

eventBus.subscribe('gl.ready', () => {
  gl = GL.gl;
});

eventBus.subscribe('gl.shutdown', () => {
  // the canvas keeps its context, and the next `GL.Init` gets the same one with everything that was not deleted
  SkeletalModelRenderer.resetGpuState();
  gl = null!;
});

/** Bytes per vertex: position `x, y, z`, texture coordinate `s, t`, normal `x, y, z`, four joint weights, four joints. */
const VERTEX_BYTES = 56;
const POSITION_OFFSET = 0;
const TEXCOORD_OFFSET = 12;
const NORMAL_OFFSET = 20;
const WEIGHTS_OFFSET = 32;
const JOINTS_OFFSET = 48;

/** The GL objects of one mesh, which every entity that uses the model shares. */
interface SkeletalGpuMesh {
  /** The bind pose. */
  readonly vertexBuffer: WebGLBuffer;
  readonly indexBuffer: WebGLBuffer;
  readonly vao: WebGLVertexArrayObject;
  /** For the shadow draws: with the pose of each instance, and without what a depth pass does not read. */
  readonly shadowVao: WebGLVertexArrayObject;
  /** `gl.UNSIGNED_SHORT` or `gl.UNSIGNED_INT`. */
  readonly indexType: number;
  readonly indexBytes: number;
}

/** The casters of a light that share a mesh, drawn as instances. */
interface ShadowBatch {
  readonly gpuMesh: SkeletalGpuMesh;
  readonly indexCount: number;
  /** Per caster the first matrix of its pose. */
  readonly poses: number[];
}

/**
 * Renderer of skeletal models (IQM). The joints of an entity are posed on the CPU, once per frame (`SkeletalPoses`), and
 * the vertex shader skins the bind pose with them (`skeletal-pose.glsl`), so the mesh is uploaded once and never again.
 *
 * The view draws entity by entity with the `skeletal` program. A shadow map gets all casters of a model in one instanced
 * draw with `shadow-skeletal`. Which frames to blend comes from the entity's sequence or its `lerp.frame`
 * (`SkeletalPoseSelection`), so frame-driven game code needs no change.
 *
 * The GL objects belong to the mesh data of the model, which every scoped view of it shares, and go when the model
 * is dropped.
 */
export class SkeletalModelRenderer extends ModelRenderer {
  /** GL objects by mesh data, created the first time a model is drawn. */
  static #gpuMeshes = new WeakMap<SkeletalMeshData, SkeletalGpuMesh>();

  /**
   * Every mesh whose GL objects exist, which the weak map cannot list. A mesh holds only GL objects, not the mesh data
   * it was made from, so this keeps no model alive.
   */
  static readonly #liveGpuMeshes = new Set<SkeletalGpuMesh>();

  /** Frees the GL objects of a model whose mesh data has been collected. */
  static readonly #gpuCleanup = new FinalizationRegistry<SkeletalGpuMesh>((gpuMesh) => {
    SkeletalModelRenderer.#freeGpuMesh(gpuMesh);
  });

  /** The casters of the light whose shadow maps are being drawn, a batch per mesh. */
  static #shadowBatches: readonly ShadowBatch[] = [];

  /** The poses of those casters, batch after batch, the per-instance attribute of the shadow draws. */
  static #instanceBuffer: WebGLBuffer | null = null;

  static readonly #cullMins = new Vector();
  static readonly #cullMaxs = new Vector();
  static readonly #shirtColor = new Float32Array(3);
  static readonly #pantsColor = new Float32Array(3);

  /** Model class this renderer is registered for. A renderer per class: the registry matches the exact class. */
  readonly #modelClass: typeof BaseModel;

  /**
   * @param modelClass The concrete class of the model format this renderer is registered for.
   */
  constructor(modelClass: typeof BaseModel) {
    super();
    this.#modelClass = modelClass;
  }

  override get profileName(): string {
    return 'skeletal models';
  }

  override getModelClass(): typeof BaseModel {
    return this.#modelClass;
  }

  /**
   * Deletes every GL object of the skeletal models: the buffers and vertex arrays of each mesh, the instance buffer of
   * the shadow draws and the pose texture. The next draw makes them again. Run on `gl.shutdown`, while this module
   * still has the context.
   */
  static resetGpuState(): void {
    for (const gpuMesh of [...SkeletalModelRenderer.#liveGpuMeshes]) {
      SkeletalModelRenderer.#freeGpuMesh(gpuMesh);
    }

    SkeletalModelRenderer.#gpuMeshes = new WeakMap();
    SkeletalModelRenderer.#shadowBatches = [];

    if (SkeletalModelRenderer.#instanceBuffer !== null) {
      gl.deleteBuffer(SkeletalModelRenderer.#instanceBuffer);
      SkeletalModelRenderer.#instanceBuffer = null;
    }

    SkeletalPoses.reset();
  }

  override setupRenderState(_pass = 0): void {
    // Every entity binds its own program and buffers.
  }

  /**
   * @param _model The skeletal model.
   * @param entity The entity being rendered.
   * @returns True when the entity is opaque.
   */
  override rendersOpaquePass(_model: BaseModel, entity: ClientEdict): boolean {
    return entity.alpha >= 1.0;
  }

  /**
   * @param _model The skeletal model.
   * @param entity The entity being rendered.
   * @returns True when the entity is translucent, which sorts it into the blended pass.
   */
  override rendersTransparentPass(_model: BaseModel, entity: ClientEdict): boolean {
    return entity.alpha > 0.0 && entity.alpha < 1.0;
  }

  override cleanupRenderState(_pass = 0): void {
    // Every entity cleans up after itself.
  }

  /**
   * Draws one entity: culls it, poses it, lights it and draws one range of triangles per material.
   * @param model The skeletal model.
   * @param entity The entity being rendered.
   * @param pass 0 for opaque entities, 2 for translucent ones.
   */
  override render(model: BaseModel, entity: ClientEdict, pass = 0): void {
    const skeletal = model as SkeletalModel;
    const meshData = skeletal.meshData;

    if (meshData === null || SkeletalModelRenderer.#isCulled(skeletal, entity)) {
      return;
    }

    const gpuMesh = SkeletalModelRenderer.#gpuMeshFor(meshData);
    const pose = SkeletalPoses.of(skeletal, entity);

    const program = GL.UseProgram('skeletal')!;
    GL.BindVAO(gpuMesh.vao);

    SkeletalPoses.upload(program.tPoses!);
    gl.uniform1i(program.uPose!, pose.start);

    gl.uniform3fv(program.uOrigin!, pose.origin);
    gl.uniformMatrix3fv(program.uAngles!, false, pose.rotation);

    const [ambientlight, shadelight, lightPosition, dynamicShadeLight, dynamicLightPosition] = EntityLighting.CalculateLightValues(entity);
    gl.uniform3fv(program.uAmbientLight!, ambientlight);
    gl.uniform3fv(program.uShadeLight!, shadelight);
    gl.uniform3fv(program.uLightVec!, lightPosition);
    gl.uniform3fv(program.uDynamicShadeLight!, dynamicShadeLight);
    gl.uniform3fv(program.uDynamicLightVec!, dynamicLightPosition);
    gl.uniform1f(program.uAlpha!, entity.alpha);
    gl.uniform1f(program.uBloomEmissiveScale!, getEntityBloomEmissiveScale(entity.effects));
    EnvProbes.bindEntity(program, entity);
    SkeletalModelRenderer.#uploadPlayerColors(program.uShirtColor!, program.uPantsColor!, entity);

    SkeletalModelRenderer.#bindShadowTextures(program);

    if (pass === 2) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    for (const range of skeletal.meshes) {
      SkeletalModelRenderer.#bindMaterial(skeletal.materials[range.materialIndex], program);
      gl.drawElements(gl.TRIANGLES, range.triangleCount * 3, gpuMesh.indexType, range.firstTriangle * 3 * gpuMesh.indexBytes);
    }

    RenderStats.c_model_draws += skeletal.meshes.length;

    if (pass === 2) {
      gl.disable(gl.BLEND);
    }

    GL.UnbindVAO();

    // Counted with the alias models' polygons in r_speeds, like the mesh models.
    RenderStats.c_alias_polys += skeletal._num_tris;
  }

  /**
   * Poses the entities the view will not cull and uploads their poses together, instead of one by one as they are drawn.
   * @param entities The entities about to be drawn.
   */
  override prepareEntities(entities: readonly ClientEdict[]): void {
    for (const entity of entities) {
      const skeletal = entity.model as SkeletalModel;

      if (skeletal.meshData !== null && !SkeletalModelRenderer.#isCulled(skeletal, entity)) {
        SkeletalPoses.of(skeletal, entity);
      }
    }

    SkeletalPoses.upload(GL.UseProgram('skeletal', true)!.tPoses!);
  }

  /**
   * Poses the casters, sorts them by mesh and uploads which pose each instance has.
   * @param casters The shadow casters of a light.
   */
  override prepareShadowCasters(casters: readonly ClientEdict[]): void {
    const batches = new Map<SkeletalMeshData, ShadowBatch>();

    for (const caster of casters) {
      const skeletal = caster.model as SkeletalModel;
      const meshData = skeletal.meshData;

      if (meshData === null) {
        continue;
      }

      let batch = batches.get(meshData);

      if (batch === undefined) {
        batch = { gpuMesh: SkeletalModelRenderer.#gpuMeshFor(meshData), indexCount: meshData.triangles.length, poses: [] };
        batches.set(meshData, batch);
      }

      batch.poses.push(SkeletalPoses.of(skeletal, caster).start);
    }

    SkeletalModelRenderer.#shadowBatches = [...batches.values()];

    const instances = SkeletalModelRenderer.#shadowBatches.flatMap((batch) => batch.poses);

    SkeletalModelRenderer.#instanceBuffer ??= gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, SkeletalModelRenderer.#instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(instances), gl.DYNAMIC_DRAW);
  }

  /**
   * Draws the casters of the last `prepareShadowCasters`, one instanced draw per mesh.
   * @param _casters The casters.
   * @param ctx The shadow pass they are drawn into.
   */
  override renderShadowCasters(_casters: readonly ClientEdict[], ctx: ShadowRenderContext): void {
    const batches = SkeletalModelRenderer.#shadowBatches;

    if (batches.length === 0) {
      return;
    }

    const program = GL.UseProgram('shadow-skeletal', true)!;
    let firstInstance = 0;

    SkeletalPoses.upload(program.tPoses!);
    gl.uniformMatrix4fv(program.uLightSpaceMatrix!, false, ctx.lightSpaceMatrix);

    for (const { gpuMesh, indexCount, poses } of batches) {
      GL.BindVAO(gpuMesh.shadowVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, SkeletalModelRenderer.#instanceBuffer);
      gl.vertexAttribPointer(ATTRIB_LOCATIONS.aPose, 1, gl.FLOAT, false, 0, firstInstance * Float32Array.BYTES_PER_ELEMENT);
      gl.drawElementsInstanced(gl.TRIANGLES, indexCount, gpuMesh.indexType, 0, poses.length);
      RenderStats.c_model_shadow_draws++;
      firstInstance += poses.length;
    }

    GL.UnbindVAO();
  }

  /**
   * Nothing to build up front: the GL objects are made when the model is first drawn, so a model that is never
   * visible costs none.
   */
  override prepareModel(_model: BaseModel, _isWorldModel = false): void {
    // See above.
  }

  /**
   * Frees the GL objects of a model's mesh now, rather than when its data is collected.
   * @param model The skeletal model.
   */
  override cleanupModel(model: BaseModel): void {
    const meshData = (model as SkeletalModel).meshData;
    const gpuMesh = meshData === null ? undefined : SkeletalModelRenderer.#gpuMeshes.get(meshData);

    if (meshData === null || gpuMesh === undefined) {
      return;
    }

    SkeletalModelRenderer.#freeGpuMesh(gpuMesh);
    SkeletalModelRenderer.#gpuMeshes.delete(meshData);
  }

  /**
   * Deletes the GL objects of a mesh, once: a mesh freed by `cleanupModel` or by the shutdown is not freed again when
   * its mesh data is collected, which may be long after the context is gone.
   * @param gpuMesh The mesh, which must not be drawn with again.
   */
  static #freeGpuMesh(gpuMesh: SkeletalGpuMesh): void {
    if (!SkeletalModelRenderer.#liveGpuMeshes.delete(gpuMesh)) {
      return;
    }

    SkeletalModelRenderer.#gpuCleanup.unregister(gpuMesh);
    gl.deleteBuffer(gpuMesh.vertexBuffer);
    gl.deleteBuffer(gpuMesh.indexBuffer);
    gl.deleteVertexArray(gpuMesh.vao);
    gl.deleteVertexArray(gpuMesh.shadowVao);
  }

  /**
   * Whether the entity is outside the view frustum. The sphere around the origin that holds every frame of the
   * model is used, so a turning entity needs no box of its own.
   * @param model The skeletal model.
   * @param entity The entity.
   * @returns True when it cannot be seen.
   */
  static #isCulled(model: SkeletalModel, entity: ClientEdict): boolean {
    const radius = model.boundingradius;
    const mins = SkeletalModelRenderer.#cullMins;
    const maxs = SkeletalModelRenderer.#cullMaxs;

    mins.setTo(entity.worldOrigin[0] - radius, entity.worldOrigin[1] - radius, entity.worldOrigin[2] - radius);
    maxs.setTo(entity.worldOrigin[0] + radius, entity.worldOrigin[1] + radius, entity.worldOrigin[2] + radius);

    return Camera.CullBox(mins, maxs);
  }

  /**
   * @param meshData The bind pose mesh.
   * @returns Its interleaved vertices, `VERTEX_BYTES` each.
   */
  static #createVertices(meshData: SkeletalMeshData): ArrayBuffer {
    const { positions, texcoords, normals, blendWeights, blendIndexes } = meshData;
    const vertexCount = positions.length / 3;
    const buffer = new ArrayBuffer(vertexCount * VERTEX_BYTES);
    const floats = new Float32Array(buffer);
    const shorts = new Uint16Array(buffer);

    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const start = vertex * VERTEX_BYTES;

      floats.set(positions.subarray(vertex * 3, vertex * 3 + 3), (start + POSITION_OFFSET) / 4);
      floats.set(texcoords.subarray(vertex * 2, vertex * 2 + 2), (start + TEXCOORD_OFFSET) / 4);
      floats.set(normals.subarray(vertex * 3, vertex * 3 + 3), (start + NORMAL_OFFSET) / 4);
      floats.set(blendWeights.subarray(vertex * 4, vertex * 4 + 4), (start + WEIGHTS_OFFSET) / 4);
      shorts.set(blendIndexes.subarray(vertex * 4, vertex * 4 + 4), (start + JOINTS_OFFSET) / 2);
    }

    return buffer;
  }

  /**
   * @param meshData The mesh data of the model being drawn.
   * @returns Its GL objects, created on the first call.
   */
  static #gpuMeshFor(meshData: SkeletalMeshData): SkeletalGpuMesh {
    const existing = SkeletalModelRenderer.#gpuMeshes.get(meshData);

    if (existing !== undefined) {
      return existing;
    }

    const vertexBuffer = gl.createBuffer();
    const indexBuffer = gl.createBuffer();
    const vertexCount = meshData.positions.length / 3;
    const useShortIndices = vertexCount <= 0x10000;

    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, SkeletalModelRenderer.#createVertices(meshData), gl.STATIC_DRAW);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, SkeletalModelRenderer.#windingFlipped(meshData.triangles, useShortIndices), gl.STATIC_DRAW);

    const stride = VERTEX_BYTES;
    const skinning = [
      { location: ATTRIB_LOCATIONS.aPosition, components: 3, type: gl.FLOAT, normalized: false, stride, offset: POSITION_OFFSET },
      { location: ATTRIB_LOCATIONS.aJointWeights, components: 4, type: gl.FLOAT, normalized: false, stride, offset: WEIGHTS_OFFSET },
      { location: ATTRIB_LOCATIONS.aJoints, components: 4, type: gl.UNSIGNED_SHORT, normalized: false, stride, offset: JOINTS_OFFSET },
    ];
    const vao = GL.CreateVAO(vertexBuffer, [
      ...skinning,
      { location: ATTRIB_LOCATIONS.aTexCoord, components: 2, type: gl.FLOAT, normalized: false, stride, offset: TEXCOORD_OFFSET },
      { location: ATTRIB_LOCATIONS.aNormal, components: 3, type: gl.FLOAT, normalized: false, stride, offset: NORMAL_OFFSET },
    ], indexBuffer);
    const shadowVao = GL.CreateVAO(vertexBuffer, skinning, indexBuffer);

    // every shadow draw points it at its part of the instance buffer. Not in the other VAO: WebGL refuses a draw with
    // an enabled attribute that has no buffer, whether the program reads it or not
    gl.bindVertexArray(shadowVao);
    gl.enableVertexAttribArray(ATTRIB_LOCATIONS.aPose);
    gl.vertexAttribDivisor(ATTRIB_LOCATIONS.aPose, 1);
    gl.bindVertexArray(null);

    const gpuMesh: SkeletalGpuMesh = {
      vertexBuffer: vertexBuffer!,
      indexBuffer: indexBuffer!,
      vao,
      shadowVao,
      indexType: useShortIndices ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT,
      indexBytes: useShortIndices ? 2 : 4,
    };

    SkeletalModelRenderer.#gpuMeshes.set(meshData, gpuMesh);
    SkeletalModelRenderer.#liveGpuMeshes.add(gpuMesh);
    SkeletalModelRenderer.#gpuCleanup.register(meshData, gpuMesh, gpuMesh);

    return gpuMesh;
  }

  /**
   * The engine culls the front face (`gl.cullFace(gl.FRONT)`), so a model whose triangles run counter-clockwise, as IQM
   * stores them, needs every triangle turned round, which is what the OBJ models get as well.
   * @param triangles Three vertex indexes per triangle, counter-clockwise.
   * @param useShortIndices Whether the vertex count fits in 16 bits.
   * @returns The same triangles, clockwise.
   */
  static #windingFlipped(triangles: Uint32Array, useShortIndices: boolean): Uint16Array | Uint32Array {
    const flipped = useShortIndices ? new Uint16Array(triangles.length) : new Uint32Array(triangles.length);

    for (let index = 0; index < triangles.length; index += 3) {
      flipped[index] = triangles[index];
      flipped[index + 1] = triangles[index + 2];
      flipped[index + 2] = triangles[index + 1];
    }

    return flipped;
  }

  /**
   * Binds the textures of a material, with the dark default for a layer it does not have.
   * @param material The material of the range being drawn.
   * @param program The `skeletal` program.
   */
  static #bindMaterial(material: SkeletalMaterial, program: GLProgramInfo): void {
    (material.diffuse ?? DefaultTextures.notexture).bind(program.tTexture!);
    (material.glow ?? DefaultTextures.blacktexture).bind(program.tGlow!);
    (material.shirt ?? DefaultTextures.blacktexture).bind(program.tShirt!);
    (material.pants ?? DefaultTextures.blacktexture).bind(program.tPants!);
  }

  /**
   * Sets the shirt and pants colors of a player entity, black for everything else, which turns the masks off.
   * @param shirtLocation Location of `uShirtColor`.
   * @param pantsLocation Location of `uPantsColor`.
   * @param entity The entity being drawn.
   */
  static #uploadPlayerColors(shirtLocation: WebGLUniformLocation, pantsLocation: WebGLUniformLocation, entity: ClientEdict): void {
    const shirt = SkeletalModelRenderer.#shirtColor;
    const pants = SkeletalModelRenderer.#pantsColor;
    const score = entity.colormap !== 0 && rendererCvars.nocolors.value === 0 ? clientRuntimeState.scores[entity.colormap - 1] : undefined;

    if (score === undefined) {
      shirt.fill(0.0);
      pants.fill(0.0);
    } else {
      PlayerColors.shirtInto(score.colors, shirt);
      PlayerColors.pantsInto(score.colors, pants);

      for (let channel = 0; channel < 3; channel++) {
        shirt[channel] /= 255.0;
        pants[channel] /= 255.0;
      }
    }

    gl.uniform3fv(shirtLocation, shirt);
    gl.uniform3fv(pantsLocation, pants);
  }

  /**
   * Binds the top-down and point light shadow maps the lighting reads, when there are any.
   * @param program The `skeletal` program.
   */
  static #bindShadowTextures(program: GLProgramInfo): void {
    const topDownShadow = ShadowMap.getActiveTopDownTexture();

    if (program.tShadowMap !== undefined && topDownShadow) {
      topDownShadow.bind(program.tShadowMap);
    }

    const topDownBlockers = ShadowMap.getActiveTopDownBlockerTexture();

    if (program.tShadowBlockerMap !== undefined && topDownBlockers) {
      topDownBlockers.bind(program.tShadowBlockerMap);
    }

    const pointShadows = ShadowMap.getActivePointTextures();

    if (program.tPointShadowMap0 !== undefined && pointShadows[0]) {
      pointShadows[0].bind(program.tPointShadowMap0);
    }

    if (program.tPointShadowMap1 !== undefined && pointShadows[1]) {
      pointShadows[1].bind(program.tPointShadowMap1);
    }

    if (program.tPointShadowMap2 !== undefined && pointShadows[2]) {
      pointShadows[2].bind(program.tPointShadowMap2);
    }
  }
}
