import fs from 'node:fs/promises';
import { after, before, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import Vector from '../../source/shared/Vector.ts';
import { content } from '../../source/shared/Defs.ts';
import { BrushModel } from '../../source/engine/common/model/BSP.ts';
import { BrushTrace } from '../../source/engine/common/Pmove.ts';
import { BSP38Loader } from '../../source/engine/common/model/loaders/BSP38Loader.ts';
import { QSMatLoader } from '../../source/engine/common/model/QSMatLoader.ts';
import { GLTexture } from '../../source/engine/client/GL.ts';
import { MaterialFlags, PBRMaterial, QuakeMaterial } from '../../source/engine/client/renderer/models/Materials.ts';
import { Mod } from '../../source/engine/common/Mod.ts';
import { createDirectoryFiles, createModelLoadContext, createSilentConsole } from '../support/modelContext.ts';

/**
 * Load the shared BSP38 test fixture (data/bsp38-tests/maps/bsp38_areaportal.bsp)
 * through a model cache of its own, mirroring the BSP29 loadBSPMap helper used by the
 * physics collision-regressions tests.
 * @param loadRenderData Whether to load as a client (decodes textures), a server skips that.
 * @returns The loaded model.
 */
async function loadBSP38Map(loadRenderData = false): Promise<BrushModel> {
  const mod = new Mod();

  mod.Init({
    files: createDirectoryFiles(new URL('../../data/bsp38-tests/', import.meta.url)),
    con: createSilentConsole(),
    loadRenderData,
  });

  return await mod.ForNameAsync('maps/bsp38_areaportal.bsp', true) as BrushModel;
}

/**
 * Load the shared BSP38 test fixture with the SURF_* flags of its texinfos replaced. All of them use one texture.
 * @param flagsOf The flags of a texinfo, by its index.
 * @returns The loaded model.
 */
async function loadBSP38MapWithSurfaceFlags(flagsOf: (texinfoIndex: number) => number): Promise<BrushModel> {
  const raw = await fs.readFile(new URL('../../data/bsp38-tests/maps/bsp38_areaportal.bsp', import.meta.url));
  const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  const view = new DataView(buffer);

  // the header is magic, version, then an offset and a length per lump; texinfo is lump 5, with 76 byte records
  // that hold their flags at byte 32
  const lumpOffset = view.getUint32(8 + 5 * 8, true);
  const lumpLength = view.getUint32(8 + 5 * 8 + 4, true);

  for (let index = 0; index < lumpLength / 76; index++) {
    view.setInt32(lumpOffset + index * 76 + 32, flagsOf(index), true);
  }

  return await new BSP38Loader(createModelLoadContext()).load(buffer, 'maps/bsp38_areaportal.bsp') as BrushModel;
}

void describe('BSP38Loader', () => {
  void describe('format detection', () => {
    void test('reports the Quake 2 BSP38 magic number, extension and name', () => {
      const loader = new BSP38Loader(createModelLoadContext());

      assert.deepEqual(loader.getMagicNumbers(), [1347633737]);
      assert.deepEqual(loader.getExtensions(), ['.bsp']);
      assert.equal(loader.getName(), 'Quake 2 BSP38');
    });
  });

  void describe('core tree loading', () => {
    void test('loads vertexes, edges, surfedges and faces', async () => {
      const model = await loadBSP38Map();

      assert.equal(model.vertexes.length, 36);
      assert.equal(model.edges.length, 83);
      assert.equal(model.surfedges.length, 148);
      assert.equal(model.faces.length, 36);
    });

    void test('loads the BSP tree and links the children and the parents of its nodes', async () => {
      const model = await loadBSP38Map();
      const { nodeTable, leafTable } = model;

      assert.ok(nodeTable.count > 0);
      assert.ok(leafTable.count > 1);
      assert.ok(nodeTable.planeNums[0] < model.planes.length);
      assert.equal(nodeTable.parents[0], -1);

      for (let node = 0; node < nodeTable.count; node++) {
        // the nodes of inline models hang from nodes that nothing refers to, they have no parents
        if (node !== 0 && nodeTable.parents[node] === -1) {
          continue;
        }

        for (let side = 0; side < 2; side++) {
          const child = nodeTable.children[node * 2 + side];

          // a node index, or a leaf as ~index; each knows the node it hangs from. Leaf 0 is the solid leaf that many nodes share.
          if (child >= 0 || ~child !== 0) {
            assert.equal(child >= 0 ? nodeTable.parents[child] : leafTable.parents[~child], node);
          }
        }
      }
    });

    void test('assigns leaf contents from the leafs lump, including the sentinel outside leaf', async () => {
      const model = await loadBSP38Map();

      const contents = [...model.leafTable.contents];

      assert.equal(contents[0], content.CONTENT_SOLID);
      assert.ok(contents.includes(content.CONTENT_SOLID));
      assert.ok(contents.includes(content.CONTENT_EMPTY));
    });
  });

  void describe('textures and materials', () => {
    void test('registers one placeholder material per distinct texinfo texture name', async () => {
      const model = await loadBSP38Map();

      // the fixture uses a single texture name across every brush face
      assert.equal(model.textures.length, 1);
      assert.equal(model.textures[0].name, 'e1u1/box1_5');

      for (const texinfo of model.texinfo) {
        assert.equal(typeof texinfo.texture, 'number');
        assert.equal(texinfo.texture, 0);
      }
    });

    void test('loads native RGB lighting data', async () => {
      const model = await loadBSP38Map();

      assert.ok(model.coloredlights);
      assert.ok(model.lightdata_rgb !== null);
      assert.ok(model.lightdata_rgb.length > 0);
    });

    void test('normalizes lightofs from a Q2 RGB byte offset to a sample count, matching BuildLightMapEx/RecursiveLightPoint', async () => {
      // Q2's dface_t.lightofs is a byte offset directly into the LIGHTING lump
      // (confirmed against ericw-tools' own light/write.cc and bsputils.cc),
      // unlike BSP29/BSP2 where lightofs is a sample count and the renderer
      // derives the RGB byte offset itself via `* 3` / `* channels`. If the
      // loader didn't divide the raw value by 3, every face's derived byte
      // range would run 3x too far into lightdata_rgb.
      const model = await loadBSP38Map();

      let maxEndByte = 0;

      for (const face of model.faces) {
        const smax = (face.extents[0] >> face.lmshift!) + 1;
        const tmax = (face.extents[1] >> face.lmshift!) + 1;
        const startByte = face.lightofs * 3;
        const endByte = startByte + (smax * tmax * face.styles.length * 3);

        assert.ok(endByte <= model.lightdata_rgb!.length, `face texinfo=${face.texinfo} lightmap range exceeds lightdata_rgb bounds`);
        maxEndByte = Math.max(maxEndByte, endByte);
      }

      // A correctly-normalized set of faces packs the lump almost exactly full
      // (light's own allocator leaves a few bytes of slack) — this is what
      // actually distinguishes "happens to fit" from "decoded correctly."
      // Without the /3 normalization, every face's byte range would run 3x
      // too far and blow past the buffer entirely, failing the bounds check above.
      assert.ok(maxEndByte > model.lightdata_rgb!.length * 0.99);
    });

    void test('loads real .wal pixel data when opted in via worldspawn _qs_wal, replacing the 1x1 placeholder', async (t) => {
      // data/bsp38-tests/textures/e1u1/box1_5.wal is a synthetic 8x8 test
      // texture (not real game content) matching the fixture's only texture
      // name, so this exercises the full textures/<name>.wal lookup path.
      // The fixture's worldspawn sets "_qs_wal" "1" to opt in.
      const fakeTexture = ({ width: 8, height: 8 } as unknown as GLTexture);
      t.mock.method(GLTexture, 'Allocate', () => fakeTexture);

      const model = await loadBSP38Map(true);

      assert.equal(model.worldspawnInfo._qs_wal, '1');
      assert.equal(model.textures.length, 1);
      assert.equal(model.textures[0].width, 8);
      assert.equal(model.textures[0].height, 8);
      assert.equal((model.textures[0] as QuakeMaterial).texture, fakeTexture);
    });

    void test('.wal loading is opt-in: skipped by default even when not on a dedicated server', async (t) => {
      t.mock.method(GLTexture, 'Allocate', () => {
        throw new Error('GLTexture.Allocate must not be called when _qs_wal is not opted in');
      });

      const bspPath = new URL('../../data/bsp38-tests/maps/bsp38_areaportal.bsp', import.meta.url);
      const raw = await fs.readFile(bspPath);
      const patched = new Uint8Array(raw);
      // ASCII text, so a latin1 decode keeps a 1:1 byte<->char index mapping
      const text = new TextDecoder('latin1').decode(patched);
      const needle = '_qs_wal" "1';
      const needleIndex = text.indexOf(needle);
      assert.ok(needleIndex >= 0, 'fixture must contain _qs_wal for this test to be meaningful');
      patched[needleIndex + needle.length - 1] = '0'.charCodeAt(0); // flip opted-in "1" to "0", same byte length

      const context = createModelLoadContext({
        loadRenderData: true,
        files: {
          LoadFile(name: string): Promise<ArrayBuffer | null> {
            throw new Error(`unexpected LoadFile(${name}) — .wal loading must not run when _qs_wal is off`);
          },
          LoadTextFile: () => Promise.resolve(null),
          LoadOptionalTextFile: () => Promise.resolve(null),
        },
      });
      const buffer = patched.buffer.slice(patched.byteOffset, patched.byteOffset + patched.byteLength) as ArrayBuffer;
      const model = await new BSP38Loader(context).load(buffer, 'maps/bsp38_areaportal.bsp') as BrushModel;

      assert.equal(model.worldspawnInfo._qs_wal, '0');
      assert.equal(model.textures[0].width, 1);
      assert.equal(model.textures[0].height, 1);
    });

    void test('does not touch GLTexture.Allocate on a dedicated server (no .wal decoding at all)', async (t) => {
      t.mock.method(GLTexture, 'Allocate', () => {
        throw new Error('GLTexture.Allocate must not be called on a dedicated server');
      });

      const model = await loadBSP38Map(false);

      assert.equal(model.textures[0].width, 1);
      assert.equal(model.textures[0].height, 1);
    });
  });

  void describe('Quake 2 translucent surfaces', () => {
    // bspflags.h: SURF_WARP 0x8, SURF_TRANS33 0x10, SURF_TRANS66 0x20
    const WARP = 0x8;
    const TRANS33 = 0x10;
    const TRANS66 = 0x20;

    void test('draws SURF_TRANS33 and SURF_TRANS66 at the alpha Quake 2 uses, and at 0.33 when both are set', async () => {
      const cases: [number, number][] = [[TRANS33, 0.33], [TRANS66, 0.66], [TRANS33 | TRANS66, 0.33]];

      for (const [flags, alpha] of cases) {
        const model = await loadBSP38MapWithSurfaceFlags(() => flags);

        assert.equal(model.textures[0].alpha, alpha);
        assert.ok(model.textures[0].flags & MaterialFlags.MF_TRANSPARENT);
      }
    });

    void test('leaves a surface without these flags opaque', async () => {
      const model = await loadBSP38MapWithSurfaceFlags(() => 0);

      assert.equal(model.textures[0].alpha, null);
      assert.equal(model.textures[0].flags & MaterialFlags.MF_TRANSPARENT, 0);
    });

    void test('makes a liquid translucent too, which stays a liquid', async () => {
      const model = await loadBSP38MapWithSurfaceFlags(() => WARP | TRANS66);

      assert.equal(model.textures[0].alpha, 0.66);
      assert.ok(model.textures[0].flags & MaterialFlags.MF_TURBULENT);
    });

    void test('lets the most translucent texinfo of a texture decide, in whichever order they come', async () => {
      const opaqueFirst = await loadBSP38MapWithSurfaceFlags((index) => [0, TRANS66, TRANS33][index % 3]);
      const translucentFirst = await loadBSP38MapWithSurfaceFlags((index) => [TRANS33, TRANS66, 0][index % 3]);

      assert.ok(opaqueFirst.texinfo.length >= 3, 'the fixture must have a texinfo of each kind for this test to mean anything');
      assert.equal(opaqueFirst.textures.length, 1);
      assert.equal(opaqueFirst.textures[0].alpha, 0.33);
      assert.equal(translucentFirst.textures[0].alpha, 0.33);
    });
  });

  void describe('visibility (PVS/PHS)', () => {
    void test('loads native cluster-indexed PVS and PHS offset tables', async () => {
      const model = await loadBSP38Map();

      assert.equal(model.numclusters, 9);
      assert.ok(model.visdata !== null);
      assert.ok(model.phsdata !== null);
      assert.equal(model.clusterPvsOffsets!.length, model.numclusters);
      assert.equal(model.clusterPhsOffsets!.length, model.numclusters);
    });

    void test('reveals a leaf to itself via PVS', async () => {
      const model = await loadBSP38Map();

      const leaf = model.getLeafIndexForPoint(new Vector(-160, 0, 24));
      assert.notEqual(model.leafTable.clusters[leaf], -1);

      const pvs = model.getPvsByPoint(new Vector(-160, 0, 24));
      assert.ok(pvs.isRevealed(leaf));
    });
  });

  void describe('brush collision', () => {
    void test('exposes brush-based collision data with valid AABBs (no clipnodes/hulls needed)', async () => {
      const model = await loadBSP38Map();

      assert.ok(model.hasBrushData);
      assert.equal(model.brushes!.length, 12);

      for (const brush of model.brushes!) {
        assert.ok(brush.mins !== null && brush.maxs !== null);

        for (let axis = 0; axis < 3; axis++) {
          assert.ok(brush.maxs[axis] > brush.mins[axis]);
        }
      }
    });

    void test('BrushTrace.testPosition blocks inside a wall and clears open space', async () => {
      const model = await loadBSP38Map();
      const zero = new Vector();

      assert.equal(BrushTrace.testPosition(model, 0, new Vector(-200, 0, 24), zero, zero), false);
      assert.equal(BrushTrace.testPosition(model, 0, new Vector(-160, 0, 24), zero, zero), true);
    });

    void test('BrushTrace.boxTrace stops at the dividing wall away from the doorway', async () => {
      const model = await loadBSP38Map();
      const zero = new Vector();

      const trace = BrushTrace.boxTrace(model, 0, new Vector(-20, 48, 24), new Vector(20, 48, 24), zero, zero);
      assert.ok(trace.fraction < 1.0);
    });

    void test('BrushTrace.boxTrace passes cleanly through the open doorway', async () => {
      const model = await loadBSP38Map();
      const zero = new Vector();

      const trace = BrushTrace.boxTrace(model, 0, new Vector(-20, 0, 24), new Vector(20, 0, 24), zero, zero);
      assert.equal(trace.fraction, 1.0);
    });
  });

  void describe('submodels', () => {
    void test('loads one submodel each for the trigger_multiple and func_door brush entities (func_areaportal has none)', async () => {
      const model = await loadBSP38Map();

      // *1 = trigger_multiple, *2 = func_door — func_areaportal's brush is
      // discarded by qbsp into the AREAPORTALS lump and gets no dmodel_t.
      assert.equal(model.submodels.length, 2);

      for (const submodel of model.submodels) {
        assert.equal(submodel.submodel, true);
        assert.equal(submodel.numBrushes, 1);
        assert.ok(submodel.hasBrushData);
      }
    });
  });

  void describe('door-to-portal mapping (modelPortalMap)', () => {
    void test('auto-derives modelPortalMap for the door sharing the areaportal doorway, matching the compiled portal group', async () => {
      const model = await loadBSP38Map();

      // *2 (func_door) fills the same doorway gap as the func_areaportal
      // brush, so BSP38Loader#computeModelPortalMap should resolve it to the
      // same portal group portalDefs independently reports for that doorway.
      assert.equal(model.portalDefs.length, 1);
      assert.equal(model.modelPortalMap['*2'], model.portalDefs[0].group);
    });

    void test('an explicit "portal" key on an unrelated brush entity overrides automatic derivation', async () => {
      const model = await loadBSP38Map();

      // *1 (trigger_multiple) sits entirely on the west side, nowhere near
      // the doorway — the geometric heuristic alone would never assign it a
      // portal (it only touches one area). Its explicit "portal" "1" map key
      // must still win via #parseExplicitPortalKeys.
      assert.equal(model.modelPortalMap['*1'], 1);
    });
  });

  void describe('areas and area portals', () => {
    void test('loads native area/areaportal connectivity from the AREAS/AREAPORTALS lumps', async () => {
      const model = await loadBSP38Map();

      assert.equal(model.numAreas, 3);
      assert.equal(model.portalDefs.length, 1);
      assert.equal(model.areaPortals.numAreas, model.numAreas);
    });

    void test('opening and closing the areaportal changes connectivity between the two sides', async () => {
      const model = await loadBSP38Map();

      const leafA = model.getLeafIndexForPoint(new Vector(-160, 0, 24));
      const leafB = model.getLeafIndexForPoint(new Vector(160, 0, 24));

      assert.notEqual(model.leafTable.areas[leafA], model.leafTable.areas[leafB]);

      model.areaPortals.closeAll();
      assert.equal(model.leafsConnected(leafA, leafB), false);

      model.areaPortals.openAll();
      assert.equal(model.leafsConnected(leafA, leafB), true);
    });
  });

  void describe('BSPX extension lumps', () => {
    // loading render data uploads the .wal textures, which needs a GL context this test does not have
    before(() => {
      mock.method(GLTexture, 'Allocate', () => ({ width: 1, height: 1 }) as unknown as GLTexture);
    });

    after(() => {
      mock.restoreAll();
    });

    void test('loads the BSPX trailer and the LIGHTGRID_OCTREE lump', async () => {
      const model = await loadBSP38Map(true);

      assert.ok(model.bspxlumps !== null);
      assert.ok('LIGHTGRID_OCTREE' in model.bspxlumps);

      assert.ok(model.lightgrid !== null);
      assert.ok(model.lightgrid.nodeCount > 0);
      assert.ok(model.lightgrid.leafCount > 0);
    });

    void test('loads the LIGHTINGDIR (deluxemap) lump with one sample per lightdata_rgb texel', async () => {
      const model = await loadBSP38Map(true);

      assert.ok(model.deluxemap !== null);
      // deluxemap and lightdata_rgb are both 3 bytes/sample over the same face layout
      assert.equal(model.deluxemap.length, model.lightdata_rgb!.length);

      let nonZeroBytes = 0;
      for (const byte of model.deluxemap) {
        if (byte !== 0) {
          nonZeroBytes++;
        }
      }
      // a real direction map should carry actual data, not just an empty/degenerate buffer
      assert.ok(nonZeroBytes > 0);
    });

    void test('propagates the deluxemap to submodels', async () => {
      const model = await loadBSP38Map(true);

      assert.equal(model.submodels.length, 2);

      for (const submodel of model.submodels) {
        assert.equal(submodel.deluxemap, model.deluxemap);
      }
    });

    void test('loads the FACENORMALS lump with unit-length per-vertex normals for every face', async () => {
      const model = await loadBSP38Map(true);

      assert.ok('FACENORMALS' in model.bspxlumps!);
      assert.ok(model.faces.length > 0);

      for (const face of model.faces) {
        assert.ok(face.vertexNormals !== null, 'expected FACENORMALS coverage for every face');
        assert.ok(face.vertexTangents !== null);
        assert.ok(face.vertexBitangents !== null);
        assert.equal(face.vertexNormals.length, face.numedges);
        assert.equal(face.vertexTangents.length, face.numedges);
        assert.equal(face.vertexBitangents.length, face.numedges);

        for (const normal of face.vertexNormals) {
          const length = Math.hypot(normal[0], normal[1], normal[2]);
          assert.ok(Math.abs(length - 1.0) < 1e-3);
        }
      }
    });
  });
});

void describe('QSMatLoader (used by BSP38Loader, BSP29Loader and BSP2Loader alike)', () => {
  void test('replaces a placeholder texture with a PBRMaterial using explicit width/height from qsmat', async (t) => {
    const fakeTexture = ({ width: 256, height: 256 } as unknown as GLTexture);
    t.mock.method(GLTexture, 'FromImageFile', () => Promise.resolve(fakeTexture));

    const context = createModelLoadContext({
      loadRenderData: true,
      files: {
        LoadFile: () => Promise.resolve(null),
        LoadOptionalTextFile: () => Promise.resolve(null),
        LoadTextFile(name: string): Promise<string | null> {
          if (name !== 'textures/test.qsmat.json') {
            return Promise.resolve(null);
          }

          return Promise.resolve(JSON.stringify({
            version: 1,
            materials: {
              'e1u1/box1_5': {
                diffuse: 'textures/test_diffuse.png',
                width: 64,
                height: 64,
                flags: ['MF_FULLBRIGHT'],
              },
            },
          }));
        },
      },
    });
    const model = new BrushModel('qsmat-test');
    model.worldspawnInfo = { _qs_mat: 'textures/test.qsmat.json' };
    model.textures = [new QuakeMaterial('e1u1/box1_5', 1, 1)];

    await QSMatLoader.load(model, context);

    assert.ok(model.textures[0] instanceof PBRMaterial);
    assert.equal(model.textures[0].width, 64);
    assert.equal(model.textures[0].height, 64);
    assert.equal(model.textures[0].diffuse, fakeTexture);
    assert.ok(model.textures[0].flags & MaterialFlags.MF_FULLBRIGHT);
  });

  void test('falls back to the loaded diffuse image size when no width/height or base texture is available', async (t) => {
    // This is the BSP38-relevant case: before native .wal loading exists, the
    // placeholder texture has no real base size, so QSMatLoader must fall
    // back to the diffuse image's own dimensions as an approximation.
    const fakeTexture = ({ width: 128, height: 32 } as unknown as GLTexture);
    t.mock.method(GLTexture, 'FromImageFile', () => Promise.resolve(fakeTexture));

    const context = createModelLoadContext({
      loadRenderData: true,
      files: {
        LoadFile: () => Promise.resolve(null),
        LoadOptionalTextFile: () => Promise.resolve(null),
        LoadTextFile: () => Promise.resolve(JSON.stringify({
          version: 1,
          materials: {
            'e1u1/box1_5': { diffuse: 'textures/test_diffuse.png' },
          },
        })),
      },
    });
    const model = new BrushModel('qsmat-test-fallback');
    model.worldspawnInfo = { _qs_mat: 'textures/test.qsmat.json' };
    model.textures = [new QuakeMaterial('e1u1/box1_5', 1, 1)]; // placeholder has no real base texture

    await QSMatLoader.load(model, context);

    assert.equal(model.textures[0].width, 128);
    assert.equal(model.textures[0].height, 32);
  });

  void test('an entry without alpha leaves a translucent Quake 2 surface translucent', async () => {
    // the PBR material does not take over the flags of the placeholder it replaces, only the alpha carries this over
    const context = createModelLoadContext({
      loadRenderData: true,
      files: {
        LoadFile: () => Promise.resolve(null),
        LoadOptionalTextFile: () => Promise.resolve(null),
        LoadTextFile: () => Promise.resolve(JSON.stringify({ version: 1, materials: { 'e1u1/glass': {} } })),
      },
    });
    const placeholder = new QuakeMaterial('e1u1/glass', 1, 1);
    const model = new BrushModel('qsmat-test-translucent');

    placeholder.flags = MaterialFlags.MF_TRANSPARENT;
    placeholder.alpha = 0.33;
    model.worldspawnInfo = { _qs_mat: 'textures/test.qsmat.json' };
    model.textures = [placeholder];

    await QSMatLoader.load(model, context);

    assert.ok(model.textures[0] instanceof PBRMaterial);
    assert.equal(model.textures[0].alpha, 0.33);
    assert.ok(model.textures[0].flags & MaterialFlags.MF_TRANSPARENT);
  });

  void test('loads the reflectmask image into the mask layer, next to the specular map, and ignores a dropped key', async (t) => {
    // a texture per path, so a mask loaded into the specular layer (or the other way around) shows
    t.mock.method(GLTexture, 'FromImageFile', (path: string) => Promise.resolve({ path } as unknown as GLTexture));

    const context = createModelLoadContext({
      loadRenderData: true,
      files: {
        LoadFile: () => Promise.resolve(null),
        LoadOptionalTextFile: () => Promise.resolve(null),
        // reflectionFloor was a key until the reflection mask replaced it: material files that still have it must load
        LoadTextFile: () => Promise.resolve(JSON.stringify({
          version: 1,
          materials: {
            'e1u1/metal': { specular: 'textures/metal_s.png', reflectmask: 'textures/metal_r.png', reflectionFloor: 0.5, roughness: 0.2 },
          },
        })),
      },
    });
    const model = new BrushModel('qsmat-test-reflectmask');

    model.worldspawnInfo = { _qs_mat: 'textures/test.qsmat.json' };
    model.textures = [new QuakeMaterial('e1u1/metal', 64, 64)];

    await QSMatLoader.load(model, context);

    const material = model.textures[0];

    assert.ok(material instanceof PBRMaterial);
    assert.deepEqual(material.reflectMask, { path: 'textures/metal_r.png' });
    assert.deepEqual(material.specular, { path: 'textures/metal_s.png' });
    assert.equal(material.roughness, 0.2);
  });
});

void describe('QSMatLoader.applySurfaceParameters', () => {
  /**
   * Builds a material as the loader does, before it applies the entry.
   * @param flags Its flags.
   * @returns The material.
   */
  function createMaterial(flags: MaterialFlags = MaterialFlags.MF_NONE): PBRMaterial {
    const material = new PBRMaterial('glass', 64, 64);

    material.flags = flags;

    return material;
  }

  void test('an alpha below 1 makes a surface that is not a liquid transparent', () => {
    const material = createMaterial();

    QSMatLoader.applySurfaceParameters(material, { alpha: 0.4 }, null);

    assert.equal(material.alpha, 0.4);
    assert.ok(material.flags & MaterialFlags.MF_TRANSPARENT);
  });

  void test('an alpha leaves a liquid to the liquid path, it is not marked transparent', () => {
    const material = createMaterial(MaterialFlags.MF_TURBULENT);

    QSMatLoader.applySurfaceParameters(material, { alpha: 0.4 }, null);

    assert.equal(material.alpha, 0.4);
    assert.equal(material.flags & MaterialFlags.MF_TRANSPARENT, 0);
  });

  void test('an alpha of 1 changes nothing about the blending', () => {
    const material = createMaterial();

    QSMatLoader.applySurfaceParameters(material, { alpha: 1 }, null);

    assert.equal(material.alpha, 1);
    assert.equal(material.flags & MaterialFlags.MF_TRANSPARENT, 0);
  });

  void test('clamps the alpha to 0..1 and skips a value that is not a number', () => {
    const tooHigh = createMaterial();
    const notANumber = createMaterial();

    QSMatLoader.applySurfaceParameters(tooHigh, { alpha: 7 }, null);
    QSMatLoader.applySurfaceParameters(notANumber, { alpha: Number.NaN }, 0.66);

    assert.equal(tooHigh.alpha, 1);
    assert.equal(notANumber.alpha, 0.66);
  });

  void test('keeps the alpha the replaced material had, a surface flag of the BSP, unless the entry has one', () => {
    const inherited = createMaterial();
    const overridden = createMaterial();

    QSMatLoader.applySurfaceParameters(inherited, {}, 0.33);
    QSMatLoader.applySurfaceParameters(overridden, { alpha: 0.9 }, 0.33);

    assert.equal(inherited.alpha, 0.33);
    assert.equal(overridden.alpha, 0.9);
  });

  void test('a refraction strength makes the material refract, and a negative one is clamped to none', () => {
    const material = createMaterial();
    const negative = createMaterial();

    QSMatLoader.applySurfaceParameters(material, { refraction: 0.5 }, null);
    QSMatLoader.applySurfaceParameters(negative, { refraction: -3 }, null);

    assert.equal(material.refraction, 0.5);
    assert.ok(material.flags & MaterialFlags.MF_REFRACT);
    assert.equal(negative.refraction, 0);
  });

  void test('without a refraction strength the material keeps the default one', () => {
    const material = createMaterial();

    QSMatLoader.applySurfaceParameters(material, {}, null);

    assert.equal(material.refraction, null);
    assert.equal(material.flags & MaterialFlags.MF_REFRACT, 0);
  });
});
