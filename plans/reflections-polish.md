# Reflections branch: polish before the PR

## Status

Review done 2026-12-18 on branch `reflections` at `fe40fb71` plus the uncommitted work of that day
("the picture's bumps", 12 modified files). The developer decided the forks the same day (section
"Decisions"). **P1 to P6 done on 2026-12-18 in one session, committed on `reflections` the same day** in one commit
with the developer's yes (phase log below; `plan-file-sync.md`, the `wad-texture-materials` skill and hellwave left
out as "For the developer" says): every item of sections A, B, E, F and G is done, dropped with a reason in the
phase log, or listed in "For the developer". Gates green; not verified in a browser beyond the console-only pass in
the phase log's last entry.

Next: the developer's part, all in "For the developer": the screen checks, the id1 push, then the PR (draft there).
After the merge:
[reflections-structure.md](reflections-structure.md).

This plan continues on the `reflections` branch: it is the last stretch of
[reflections-rework.md](reflections-rework.md) before its PR, not a new feature.

### How this plan is worked

The developer wants the whole plan worked through in one go, without stopping for questions. That
replaces the `plan-first-workflow` skill's "one phase per session" for this plan only; the rest of the
skill holds. So:

- **Work the phases in order and do not stop between them.** After each phase: `npm run typecheck` at
  zero, `npx eslint --fix` clean on what was touched, `npm test` green, and a short entry in "Phase log"
  at the end of this file (what was done, what was dropped and why, what is left for the developer).
  If the session's context is summarized on the way, this file and its log are what to continue from.
- **Never stop to ask.** Where an item needs the developer (a look on screen, a push, a judgment of the
  look), do everything that does not depend on it, write the item into "For the developer" at the end of
  this file, and go on. A finding that turns out not to hold is dropped with one line in the phase log.
- **No GPU browser runs at all** (no `browser-ui-verification`, no capture scripts, no dev server with a
  page): the notebook overheats and nobody is there to allow one. Every phase log says plainly "not
  verified in a browser", and everything that needs eyes goes into "For the developer" with the exact
  scene, cvars and what should be seen. Unit tests, `npm run typecheck` and Node scripts are fine.
- **No commits, pushes or PRs** unless the developer said otherwise when starting the session. The skill
  asks for a confirmation per commit and none was given. The work stays in the working tree; do not
  stash, reset or check out anything, the tree also holds the developer's uncommitted work.
- **`source/game/id1`** (submodule) and **`source/game/hellwave`** (its own repo) are not edited.
- **`data/hellwave/materials/doom.qsmat.json` and `test.qsmat.json`** are local files outside version
  control with the developer's edits. The developer allowed renaming the old keys in them (decision 2):
  copy each to `<name>.before-rename` first, rename keys only, change no value, and name the two backups
  in "For the developer".
- **Performance**: the project's rule is measured attribution first, never a guessed fix. Without a GPU
  run that leaves only what section D marks "safe without a number"; the rest goes to "For the
  developer".
- **Do not swap source files in place** to compare builds; a watch build may be running.
- Read the skills that match before touching their area: `shader-chunks` (any `.frag`/`.vert`/chunk),
  `writing-engine-tests` (tests), `dockerfile-fixture-sync` (new fixtures or top-level paths),
  `event-bus-docs-sync` (if an event changes).

How to read the findings: line numbers are of the working tree on 2026-12-18 and will drift, so find the
code by the names given. "Confirmed" means the review's lead read the code and it holds. "Reported" means
one reviewer read it and gave evidence, and it was not checked a second time: read the code before
acting, and drop the item with a note in the phase log if it does not hold. "Unconfirmed" means a
suspicion that cannot be proven without a look on screen.

## Context

The branch is 49 commits and about 28,000 added lines over `main` (about 12,000 of engine source and
shaders, 8,000 of tests, 7,000 of plans). It adds reflection probes with an atlas and a baker, screen-space
reflections as a pass, planar reflections with occlusion queries, an ambient cube for models, glint
sources, and the qsmat keys that drive them.

What the review found, in short:

- **The gates are green.** `npm run typecheck` at zero, ESLint clean on every changed file, 3865 tests
  passing. A grep of the added lines for the mechanical style rules found three `forEach` and nothing
  else (no `any`, no JSDoc types, no `var`, no removed TODO).
- **The design holds.** The pure-logic classes (`EnvProbePlacement`, `EnvProbeSchedule`,
  `EnvProbeVariantCache`, `EnvProbeEntityChoices`, `GlintSources`, `PlanarOcclusion`) are GL-free and
  tested on behavior. The state save and restore around the mirrored view and the bake is careful. The
  SSR chain's shaders are well built. The TypeScript-to-GLSL contract (uniform names, sampler units,
  attachment order) matched everywhere it was checked. The depth-copy trap of `CLAUDE.md` is respected.
  No reflection energy is added twice.
- **Six defects** sit at the edges: a camera matrix one frame late in the mirrored view, shutdown
  handlers that throw, stale bakes kept, SSR targets never freed, pictures that freeze when the frame is
  not captured, and a submodule pointer at an unpushed commit (section A).
- **The ride left residue**: a draw path that cannot be reached any more, a compatibility shim for keys
  that never shipped, a parked feature that still runs at every map load, duplicated data in the probe
  row, cvar texts of older designs, comments that cite plan phases (section B).
- **Three files outgrew themselves**: `BrushModelRenderer.ts` (3417 lines, +1127 on this branch),
  `PlanarReflections.ts` (910), `TransparentPass.ts` (1027), and in GLSL `envprobe.glsl` (422) and
  `shadeBrushSurface` (235 lines, five `out` parameters) (section C).
- **The docs are accurate but read as a phase log**, and the two plans (7000 lines) are not in a state
  a new session can take over from alone (section F).

## Goals

- Fix the defects of section A, each with a test that would have caught it.
- Remove what the branch added and no longer needs.
- Bring the cvars, docs and comments in line with what the code does now.
- Leave the two plans in a state the skill asks for, and the branch ready for its PR.

## Non-goals (this pass)

- New reflection features, or retuning the look.
- The open items of the rework plan that are design questions (its open questions 1, 4, 6, 7; the SSR cost
  under MSAA; translucent models in the mirrored view). They stay recorded there.
- Restructuring code the branch did not touch.
- The large file splits (`BrushModelRenderer.ts`, `envprobe.glsl`, `shadeBrushSurface`, `EnvProbePlacement.ts`,
  `RenderTarget.ts`): they become a follow-up plan (decision 3, section C).
- Anything that changes the look on purpose. Without a browser pass this session cannot judge it.

## Design

### A. Defects

**A1. The first mirrored view of a frame uses last frame's rotation.** Confirmed.
`Camera.UpdateMatrices()` has one per-frame caller, `R.SetupGL` (`R.ts`, after the planar block), and
`PlanarReflections.Render` runs before it. `ScreenFrame.Prepare` calls only `UpdateViewVectors()`. So
`Camera.BeginMirror` reflects this frame's `vieworg`/`vpn`/`vright`/`vup` and builds the frustum from
them, but takes `Camera.rotation` (what `uViewAngles` and the oblique near plane use) from the frame
before. `EndMirror` calls `UpdateMatrices()`, so only the first mirrored view of a frame is wrong; with
the default budget of 1 that is every picture. `Camera.ScreenBounds`, which ranks the candidates in
`BrushModelRenderer.collectPlanarSurfaces`, reads last frame's `viewMatrix` for the same reason.
Unconfirmed: on the very first frame `Camera.viewMatrix` is `null` and `Camera.rotation` is `[]`.

- Fix: call `Camera.UpdateMatrices()` next to `UpdateViewVectors()` in `ScreenFrame.Prepare`, or at the
  top of the frame in `R.RenderScene` before anything reads the matrices. Check what else between the two
  points reads `Camera.rotation`/`viewMatrix` (shadow maps, the probe baker's restore).
- Test: in `test/renderer/camera.test.ts` change `viewangles`, call only `UpdateViewVectors()`, then
  `BeginMirror`, and assert that a point on the mirror plane projects to the same pixel in both views.
  Today's tests always call `UpdateMatrices()` first, which hides it.
- The developer had noticed the laggy reflection independently before the review, so this is a seen
  defect, not only a read one.
- For the developer afterwards: look at a mirror or a pane while turning, and once at the flicker of the
  rework plan's "R9d step 2" (walking toward a window). A picture that lags the view by a frame while
  the angles move could be part of that flicker; this is a guess, the plan measured it on a walk.

**A2. `gl.shutdown` handlers free GL objects after the context is gone, and throw.** Confirmed by reading;
the reviewer reproduced it in a scratch test. `EmissionMeter.ts`, `EnvProbeAmbient.ts` and
`EnvProbeBaker.ts` subscribe to `gl.shutdown` with `Clear()`, which calls `RenderTarget.free()`.
`GL.Shutdown` nulls its `gl` before publishing, and `RenderTarget.ts` nulls its own in a listener
registered earlier, so `free()` hits `null.deleteFramebuffer`. `EventBus` dispatch has no try/catch: the
remaining listeners and the rest of the client shutdown are skipped. The meter's and the ambient's targets
outlive `R.ClearAll`, so they are live at shutdown after any map with probes. The tests miss it because
every `afterEach` calls `Clear()` before publishing `gl.shutdown`.

- Fix: on `gl.shutdown` drop the handles without freeing, as `EnvProbeAtlas.forget()` and
  `PlanarReflections.Forget()` do: add a `Forget()` to the three classes. Fix the JSDoc of
  `EnvProbeAtlas.free()`, which still says it is for `gl.shutdown`.
- Test: one per class that publishes `gl.shutdown` with live resources and expects no throw.

**A3. `Shutdown()` methods nobody calls; SSR targets are never freed.** Confirmed.
`ScreenSpaceReflections.Shutdown()`, `PlanarReflections.Shutdown()` and `PlanarOcclusion.Shutdown()` have
no caller in `source/` (only each other and tests). With `r_ssr 0` or `r_envprobe 0`,
`ScreenSpaceReflections.Run()` returns early and keeps the depth pyramid, the march target, two resolved
targets, the composite and the source picture; the reviewer estimates about 40 MB at 1080p, not measured.
`PostProcess.requestSurfaceOutputs(false)` releases its attachments at once, by contrast.

- Fix: free the SSR targets once in the not-applicable branch of `Run()` and reset the pyramid's size.
  Then either delete the three `Shutdown` methods (tests use `invalidate()` and the `gl.shutdown` event)
  or call them from a real teardown. One path, not two.
- Test: `r_ssr` going to 0 frees the targets; the `gl.shutdown` → `Forget()` → recreate path of SSR.

**A4. Stale probe bakes are kept in textures of their own.** Confirmed by reading.
`EnvProbeVariantCache.invalidate()` renames signatures to `stale N`, and its JSDoc promises that `spare()`
hands those values back before anything new is made. `spare()` only hands one back when the list has
reached `limit` (`r_envprobe_variants`, default 4). After `r_envprobe_rebake`, or a change of
`r_envprobe_emissive` or `r_fullbright`, a probe with one stale bake gets a new bake object;
`EnvProbeBaker.#keepShownBake` then copies the stale layer into a new texture that no signature can find
again. Cost: one full mip chain per probe (about 175 KB at size 64, 16 times that at 256, up to 256
probes).

- Fix: `spare()` prefers stale variants regardless of the limit, or `invalidate()` returns the values
  that are not shown for the baker to free.
- Test: after an emissive change with variants 4, `EnvProbeBaker.memoryBytes` stays at one layer per
  probe. `test/renderer/env-probe-schedule.test.ts` only checks limit 1, where it happens to work.

**A5. Planar fades and pictures freeze when the frame is not captured.** Reported.
`R.ts` calls `PlanarReflections.Render` only under `PostProcess.needsSceneCapture()`. When that turns
false, `#fades` and `#pictureTargets` keep the last frame's content; `bind()` still hands opaque mirrors
a frozen picture at full weight and `pictureCovers()` still suppresses the screen march.

- Fix: move the gate into `Render` (a parameter, or a small `Skip()` that clears the fades). Test it.

**A6. `source/game/id1` points at a commit that is not pushed.** Confirmed locally: the pointer moved
from `7ae75e4a` to `b6cf81b6`, which is only on the local id1 branch `reflections`. The reviewer's
`git ls-remote` showed id1's remote `main` at `7ae75e4` and no `reflections` branch there. A clone of the
merged engine could not check out the submodule.

- Not this session's to do (no pushes): it goes into "For the developer": push the id1 branch, merge its
  PR, re-point the engine at the commit that lands on id1's `main`. `reflections-rework.md` says near its top that "id1 is not touched"; correct it.

**A7. Smaller defects.** All reported unless marked.

- `ssr-march.frag` `faceNormalFromDepth`: at the first and last column and row the clamped neighbor is
  the texel itself, the difference is exactly zero, and the "nearer one" pick always takes the zero
  vector: `normalize(cross(0, …))`. Confirmed by reading. Take the other neighbor at a border and guard
  the normalize.
- `turbulent.frag`: the liquid's `reflectedDirection` goes into `marchScreenReflection` unlifted, while
  `brush-refract.frag` and `ssr-march.frag` lift it with `HORIZON_MARCH_LIFT`. With a wave tilt of 0.15
  part of each wave sends the ray under the water at grazing angles. Unconfirmed on screen (for the
  developer: `r_planar_reflections 0`, a pool at a shallow angle, `r_ssr` 0 against 1). Apply the fix
  anyway, it only makes the third caller do what the other two do: one
  `liftAboveFace(direction, faceNormal)` in `ssr-trace.glsl` used by all three, the constant moved there
  from `specular.glsl`.
- `ssr-composite.frag`: the swap is `lit + confidence * (light * a - reflection.rgb)` on two 8-bit
  targets clamped separately, so where color and probe reflection both saturate (a lamp in a probe on a
  reflective floor, `r_envprobe_emissive` above 1) a confident dark hit subtracts too much. Unconfirmed on
  screen. Do not change the composite's math unseen: describe it under "Known limits" in
  `docs/reflections.md` and put it into "For the developer" (such a floor, `r_ssr` 0 against 1, a dark
  patch where the highlight was; the candidate fix is fading the swap where the stored value is at 1).
- `brush-shading.glsl`: `r_planar_reflections_debug 1` replaces the color but leaves the reflection
  output on, so the screen pass subtracts a share the color no longer holds; `brushDisplayColor` has no
  `max(lit, 0.0)` before its `pow` (`litToDisplay` has). Zero the reflection in that mode, add the `max`.
  The same debug mode blacks out liquids even without a picture while panes test `uPlanarReflection`.
- `envprobe.glsl` `boxProjectedDirection`: `sign(R) * max(abs(R), 1e-4)` is 0 for a component that is
  exactly 0, so the guarded division still divides by zero. `ssr-trace.glsl` does it right with a ternary.
- `ScreenSpaceReflections.ts`, the depth pyramid: `pyramid.bind(...)` before `texStorage2D` and
  `texParameteri` (three places). `bindTexture2D` skips `activeTexture` when the texture is already on
  the unit, which is the hazard `GLRenderTexture.bindForUpdate` exists for. Confirmed; it works today by
  bind order. Use `bindForUpdate`.
- `ScreenSpaceReflections.Run` and `PrepareForwardMarch` leave scene attachments bound on units 1 to 4.
  `PlanarReflections.#compose` puts `null_texture` back for this reason. Unconfirmed as a live bug (a
  blended program that leaves one of those samplers unbound would draw into what it samples). Bind
  `DefaultTextures.null_texture` at the end of both.
- `EnvProbeAmbient.Poll` walks its pending readbacks newest first: two with the same `out` that signal
  in one poll leave the older result. Narrow. Iterate oldest first.
- `EnvProbePlacement.AssignBatches` takes the lowest leaf's fallback even when it is -1;
  `EnvProbes.probesOfLeafs` takes the lowest leaf that has one. Use the second rule in both (this is
  also R8b "Left open" 4 of the rework plan).
- `BrushModelRenderer.HasRefractingMaterials` counts `refraction: 0`; `#isRefractingMaterial` requires
  more than 0. A map whose only refraction entry is 0 pays for the scene capture and refracts nothing.
  One predicate on the material.
- `PlanarReflections.ts`: `rendererCvars.refractReflectScale.value || 0.5` repeats the default; 0 or NaN
  becomes 0.5 instead of clamping to `MIN_SCALE`.
- `brushBloomDlightScale` is passed raw (negative or NaN reaches the shader), `brushBloomSpecularScale`
  goes through the resolver and a `?.` on a cvar that is never null. Both through the resolver.
- The mirrored view counts into the main view's `r_speeds` (`c_entities` in `R.DrawEntities`,
  `c_brush_draws` for occlusion boxes in `PlanarOcclusion.Test`). Skip while
  `PlanarReflections.rendering`, or give them their own counters.
- `PostProcess.#effectsSampleDepth`: under MSAA the end-of-frame depth resolve happens only when an
  effect lists `depthTexture` in `sampledTextures`. Correct today; the `stackable && stacked` branch has
  no test. Add it, and consider a `console.assert` when an effect's program has `tDepth` and does not
  list the depth texture.
- `ClientEntities.ts` `#hideBody`: a hidden body that is itself attached to a parent is not resolved for
  the mirror. Unconfirmed that any game does this. Note the limit in `getHiddenBodyEntities`' JSDoc.

### B. Leftovers of the long ride

**B1. An entity's "own" refracting glass can no longer be drawn.** Reported, half confirmed:
`#refractsOwnGlass` is true only for a refracting chain without a plane, the display lists build every
refracting material per plane, and a chain lacks a plane only when `face.plane === null`. The reviewer
found that all three BSP loaders always set it. The type is still `Plane | null` (`BaseModel.ts`).

- First confirm it by reading where `BSP29Loader.ts`, `BSP2Loader.ts` and `BSP38Loader.ts` build their
  faces, and that nothing else builds a `Face` for a brush model. If a face can lack a plane after all,
  leave the path, drop this item and say so in the log. If not: add
  `console.assert(face.plane !== null)` in `BrushModelRenderer.#facingPlane` and delete `#refractsOwnGlass`,
  `#hasRefractingGlass`, the refractive `_renderTransparentSurfaces(..., true, -1)` in `render()`, and
  the glass branches of `refractionOfEntity` and `entityMarchesScreen`. The nested ternary that selects
  chains in `_renderTransparentSurfaces` becomes two plain cases.
- Rewrite the tests that reach the path with hand-written three-entry chains on a model built by
  `_buildBrushModelDisplayLists`.

**B2. A compatibility shim for qsmat keys that never shipped.** Confirmed: `reflect`, `environmentLight`
and `lightSpecular` were introduced and renamed on this branch (`main` has only `alpha` and
`refraction`). `QSMatLoader.ts` carries `FormerMaterialKeys`, `MaterialEntry`, `renameFormerKeys` and a
warning loop; `docs/qsmat-format.md` carries "Formerly …" notes; `test/common/qsmat-surface-parameters.test.ts`
tests the renaming; `reflectionFloor` is still mentioned in a JSDoc and a BSP38 loader test. The only
users of the old names are two local hellwave material files and the untracked `wad-texture-materials`
skill.

- Decided (decision 2): rename the keys in the two material files (see "How this plan is worked" for the
  backup), then delete `FormerMaterialKeys`, `MaterialEntry`, `renameFormerKeys`, the warning loop, the
  "Formerly …" notes and the "files written before 2026-12-18" sentence in `docs/qsmat-format.md`, the
  renaming tests, and the `reflectionFloor` mentions. The untracked `wad-texture-materials` skill is not
  part of this branch: leave it, and name its stale `lightSpecular` in "For the developer".

**B3. Glints are parked and still paid for.** Confirmed in the docs ("Parked: off by default").
`Glints.NewMap` and `Update` measure every glowing material through `EmissionMeter` and trace per probe
on every map; `Glints.bind` fills the source lists per model draw before its `scale <= 0` gate; the four
lit model programs compile `glints.glsl` with two `vec4[8]` uniform arrays; `docs/reflections.md` spends
about 55 lines on it.

- Decided (decision 1): remove glints from the branch. That is `Glints.ts`, `GlintSources.ts`,
  `include/glints.glsl` and its include and call in `entity-lighting.glsl`, the glint uniforms in
  `ShaderPrograms.ts`, `r_envprobe_glints`, the command `r_envprobe_glint_list` (and any other glint
  command), the calls from `EnvProbes.ts`, `EnvProbeBaker.ts` and the model renderers, the tests
  `glints.test.ts` and `glint-sources.test.ts` and the glint cases in `env-probes.test.ts`, the section
  in `docs/reflections.md`, and the rows in `docs/shader-chunks.md`.
- `EmissionMeter.ts` and `emission-measure.frag`/`.vert` go too if, after that, nothing but glints used
  them (grep; `EnvProbeBaker` may). If something else does, they stay and A2 applies to the meter.
- Record in the phase log the last commit that has glints (`fe40fb71`), so they can be brought back.
- Every glint item elsewhere in this plan (A2's meter if it goes, B5's Smith and Schlick copy, B7's
  command registration and double export, B8's `GlintSources` comments, G's glint tests) falls away;
  skip it.

**B4. The probe data row carries the box twice.** Confirmed by two reviewers independently.
`EnvProbeAtlas` writes texels 9 and 10 from the same `boxMins`/`boxMaxs` as texels 1 and 2, plus
`blendDistance`, which is one cvar value for every probe; texel 2.w ("1 when shown") is read by no
shader. `probeInfluence` in `envprobe.glsl` fetches them per listed probe per fragment.

- Fix: blend distance as a uniform (or in 2.w), drop texels 9 and 10, `PROBE_DATA_TEXELS` to 9, read the
  box once. Update the `EnvProbe.blendDistance` JSDoc, `docs/reflections.md` and
  `test/renderer/env-probe-baker.test.ts`. If the influence box is meant to differ from the projection
  box later, keep the texels and say so in the comment instead.

**B5. Duplicated logic.**

- `BrushEnvProbeWorld.#collectLeafs` (`EnvProbes.ts`) is the same tree walk as
  `BrushModel.collectLeafsOfBox` (`BSP.ts`), both added on this branch. Call the BSP one. The rework plan
  counts four copies of the box-to-leafs walk in all (R8 "Left open" 5): find and fold them.
- The save and restore of viewport, GL switches and bound target is written three times
  (`EnvProbeBaker`, `EnvProbeAmbient`, `EmissionMeter`) and has drifted (only the baker restores
  `depthMask`), and twice more in `ScreenSpaceReflections.Run`/`PrepareForwardMarch`. One small scope
  class next to `RenderTarget`. The SSR ones can restore `gl.viewport(0, 0, PostProcess.width,
  PostProcess.height)` instead of `gl.getParameter(gl.VIEWPORT)`, which allocates.
- `EnvProbeBaker.#bakeFormat()` and `#probeFormat()` are identical.
- The per-pass uniform preamble of `BrushModelRenderer` exists in six copies and the branch edited each:
  one `#beginBrushProgram(program, origin, angles, alpha, emissiveScale)`.
- The moved plane of an entity is computed three times though `EntityPlaneReach.plane` holds it
  (`#bindEntityChainPlane`, `#chainPictureCovers`, `#collectEntityPlanarSurfaces`, the last with a
  `new Plane(new Vector())` per chain per frame). Use the cached plane, delete `#movedPlane`.
- `scripts/measure-probe-influence.mts` re-implements `EnvProbes.#placeSites`; its usage string says
  `--max 64`, the default is 128. A pure `EnvProbePlacement.Sites(...)` both call.
- The light style count 64 is spelled four ways (`LIGHTSTYLE_COUNT`, `MASK_STYLES`, two literals);
  `LUMINANCE_WEIGHTS` in `EmissionMeter.ts` is repeated as literals in `EnvProbeBaker.#lightAt`;
  `RankBySize` is computed three times per map load.
- GLSL: `VIEW_MODEL_DEPTH_FAR = 0.3` in four `ssr-*.frag` files (it has to match `R.ts`); the "drawn"
  mask in three; an unnamed `65000.0` (half-float ceiling) in six files and `60000` in `envprobe.glsl`;
  the scene-to-radiance expression in four. One chunk owning them (for example `scene-radiance.glsl`).
  Smaller: `ggxLobe` and `ggxLobe4` share a body; Smith and Schlick are written again in `glints.glsl`,
  without the zero-half-vector guard; `PI` three times; the pixel-size-per-depth expression twice.

**B6. Dead or test-only members.**

- `ResolveLiquidReflection(value, scale)`: the only caller passes `1.0`. Drop `scale`. Resolve the map's
  liquid strength once per pass, not with `Number.parseFloat` per draw.
- `ssr.glsl`: `ssrWeightFade(weight, threshold)` has one caller and one threshold; `planeNormal` "zero
  for none" is never zero. Both are remains of the removed in-shader march.
- `uEnvProbeAmbient` is declared in `envprobe.glsl`, read only by `entity-lighting.glsl`, registered and
  uploaded for `brush`, `brush-refract` and `turbulent`. Move the declaration to `entity-lighting.glsl`
  and the write to `EnvProbes.bindEntity`. `uPlanarReflectionDebug` is declared in a chunk that never
  reads it.
- Public or optional only for tests: `Camera.clipPlane` (make it `#clipPlane`),
  `PlanarReflections.Covers`, `PLANAR_REFLECTION_UNIFORMS`, the default arguments of `GatherCandidates`
  and `SelectPlanes`, `TransparentPass.CollectSprites`, `EnvProbes.probesOfBatch`,
  `EnvProbeSchedule.isDirty`, `EnvProbeVariantCache.count`, `EnvProbeAtlas.array` (no caller at all).
  Most fall away with the splits of section C; otherwise make the parameters required and un-export.
- `scripts/renderer-capture/flicker.mjs`: `flicker()` and `differencePicture()` are exported and unused,
  while `docs/browser-verification.md` says the metric was "checked on synthetic frames". Either delete
  them or use them in a unit test that pins the ramp and the pop.

**B7. Things that read as clever or do hidden work.**

- `#bindEntityChainPlane` returns -1 or `2 * planeIndex + picture bit`, decoded with `% 2`. Return a
  small `{ plane, picture }` or two locals, and unbind the picture the same way in all three places.
- `PlanarCandidate.farthest` is `readonly` and made writable through an intersection type, followed by a
  filter and map that copy every candidate. A private draft interface.
- `TransparentPass.MayMarchScreen` sets `brushRenderer.setRefractionDistance(...)` before asking: pass
  the distance to `entityMarchesScreen` and `entityGlassPlaneMarchesScreen`.
- `EnvProbeBaker.isHDR` is a getter that prints to the console once and is called per draw. Report once
  in `#createResources`.
- `EnvProbes.Init` registers Glints' console command; `BrushModelRenderer` allocates
  `Int16Array(PROBE_LIST_SIZE)` to call `EnvProbes.probesOfLeafs` (return `{ list, fallback }`);
  `DefaultTextures.ts` imports `PROBE_DATA_TEXELS` from `EnvProbeAtlas.ts`, which imports it back;
  `ENV_PROBE_BAKE_UNIFORMS` lives in `FrameUniforms.ts` while its planar twin lives with its user.
- `EnvProbePlacement.Automatic` mutates its `spacing` parameter; `#rankCandidates` has no return type.
- `forEach`: `EnvProbes.List_f`, `Glints.List_f`, `GlintSources.ForProbes`, one in `camera.test.ts`.
- `Glints.ts` and `GlintSources.ts` export the class both named and as default.
  `ScreenSpaceReflections` has `wanted()` as a method beside `applicable` as a getter.

**B8. Stale comments and JSDoc.** Fix each against the code; where one cites a plan phase ("Phase R5",
"R4", "R9a", "R9d", "Phase 10"), state the fact or point at `docs/reflections.md`, since plans are working
files.

- `EnvProbeBaker.ts`: `MAX_VARIANTS` ("the least" should be "the most"); `baking` ("read in exactly
  these places" omits `Glints` and `PlanarReflections`); `#ensureSchedule`; over-long joined lines here
  and in `EnvProbeAtlas.ts`.
- `EnvProbeAmbient.ts`: says it puts the program back; it does not.
- `PlanarReflections.ts`: `#renderMirroredView` ("visible batches"), `#pictureTarget` ("below the
  budget"), `#blurred` ("On by default again since 2026-12-18", a changelog line), `invalidate`, two
  unwrapped 200-character lines in the class JSDoc.
- `Visibility.visframecount`: `MarkRevealed` and `RestoreMarking` bump it too.
- `GlintSources.ts`: "Phase 10 sizes its uniform arrays"; `#facingOf` says 0 where the code returns 1.
- `ScreenSpaceReflections.ts`: "in five full-screen draws"; the comment in `PrepareForwardMarch` that
  holds only without MSAA. `FrameUniformOverrides` JSDoc says "a probe bake" only.
- `BrushModelRenderer.#addChain` documents a `plane` parameter it does not have.
- GLSL: `entity-lighting.glsl` (two comments run together, "brighter or colored" is wrong, the header
  omits skeletal); `brush.frag` ("no march: …") and `brush-shading.glsl` ("as it always did") describe
  the removed march; two fused comments above the reflection block of `brush-shading.glsl` and a
  12-line sentence at its top; `ssr-source.frag` cites the wrong Karis reference.
- Add the one-line note "of the batch's bounds, not of the map" to `PlanarReflections.#nearestOfBox`,
  `#farthestOfBox` and `TransparentPass.#liesBehind`, as `PlanarOcclusion.#holds` has it: they are
  deliberate departures from the BSP-planes rule.

**B9. Shader style against the `shader-chunks` skill.**

- `envprobe.glsl` has `precision highp sampler2DArray;` inside a chunk; the rule keeps precision in each
  program. Move it to the four model `.frag` files, or amend the rule.
- Per-fragment early returns and breaks without the comment the rule asks for (`envprobe.glsl`, the box
  test and the parallax loop); `if (known <= 0.0) return 1.0;` should be branchless; `ssr-composite.frag`
  has an `if`/`else if` chain on `uDebug` where `brush-shading.glsl` uses `switch`.
- Small kernels in loops where the rule says unroll: the 3×3 in `ssr-resolve.frag`, the 2×2 in
  `ssr-march.frag`, `ssr-composite.frag`, `ssr-source.frag`. Unroll, or write the exception into the skill.

### C. Structure

Decided (decision 3): three cheap moves now, everything else as a follow-up plan on a fresh branch after
the merge, so the reflections PR does not grow by a large move-only diff.

**Now (P4)**, moves only, no behavior change, tests moved with the code:

- `PlanarReflections.ts`: the pure selection and fade logic (`SamePlane`, `GatherCandidates`,
  `SelectPlanes`, `AdvanceFades`, `FadeRange`, `Covers`, `Budget`, the types; about 300 lines) into
  `scene/PlanarSelection.ts`. This removes the `PlanarOcclusion` ↔ `PlanarReflections` import cycle and
  most of the test-only exports of B6.
- `TransparentPass.ts`: the scene-copy planning (`PlanSceneCopies`, `PlanItemRects`, `PlanCopyRects`,
  `SharesCopy`, `#planeOf`, `#liesBehind`; about 190 lines, already tested alone) into its own file next
  to it.
- `EnvProbes.ts`: `BrushEnvProbeWorld` into its own file (the script and the tests import it alone).

**Follow-up plan**: [reflections-structure.md](reflections-structure.md) (written in P4; not started, for a new branch
from `main` after the reflections PR is merged).

### D. Performance

Each is a per-frame cost the review read, none measured, and this session cannot measure on the GPU.

**Safe without a number** (the same result computed several times, or data nobody reads; no tradeoff to
weigh): the first three items below, the double `envProbeOcclusion` call, and the order of the tests in
`ssr-trace.glsl`. Do these in P3.

**Everything else** is not touched: copy the list into "For the developer" as "to measure" (`r_speeds`,
`r_bench`, `scripts/renderer-capture/gpu-bench.mjs`, a profile with many moving entities, a glass-heavy
map), so a measured session can pick it up.

- `EnvProbeBaker.#priority` decompresses the view leaf's PVS once per dirty probe per frame
  (`getPvsByLeaf` builds a new `Visibility` each call). Fetch it once in `Step`.
- `PlanarReflections.#visibilityOf` decompresses one PVS per leaf of the candidate for every mirrored
  view every frame (also R9b "Left open" 4). Cache the union by the candidate's leaf list.
- A landed ambient readback rewrites every row of the data texture (`writeRows`, a `Float32Array(44)`
  and a `texSubImage2D` per probe). Write the one row.
- `EnvProbePlacement.NearestVisible` maps and sorts all probes whenever an entity moves 8 units;
  `EnvProbes.bindEntity` copies a vector per entity draw.
- Model programs run `envProbeAmbientRatio` (up to 45 `texelFetch`) and `envProbeOcclusion` per fragment
  though an entity's blend is constant over the model, also when `uEnvProbeAmbient` is 0. Blend on the
  CPU in `EnvProbes.bindEntity` and upload uniforms.
- `brush-shading.glsl` calls `envProbeOcclusion` twice with the same arguments; `ssr-trace.glsl` computes
  `viewDepthToWorld` and the own-plane test per level-0 candidate before the cheap gap test.
- Per-frame allocations in planar selection: `GatherCandidates`, `#choosePlanes`,
  `collectPlanarSurfaces` (which walks the visible leafs three times and builds items whose distance is
  thrown away), `Camera.BeginMirror`, `TransparentPass.PlanItemRects` (its neighbor `#copyRects` is
  pooled), `gl.getParameter(gl.VIEWPORT)` in `PlanarReflections.Render`.
- `RenderTarget.#setDrawBuffers` allocates an array on every call (cache by count, at most 8).
- `FrameUniforms.Upload` now runs per mirrored view and per bake face too and re-parses the fog color
  string each time (also R9b "Left open" 1).
- The MSAA resolve re-wires the scene framebuffer about 20 times per resolve and now runs twice a frame;
  a single-attachment resolve framebuffer per scene texture would remove that and the public-for-tests
  `_resolveMSAAColorAttachment`.
- Each glass plane item repeats the whole entity setup (program, lighting, about ten uniforms).

### E. Cvars

All 26 new cvars have a reader and are in `docs/reflections.md`. Every removal or rename below also
changes the cvar table of `docs/reflections.md`, the tests that name the cvar, and `docs/console.md` if
it lists it. Grep `source/game/` for each cvar that is renamed or removed; those repos are not edited,
so name each hit in "For the developer". Texts to fix:

- `r_envprobe`: it is the master switch of every reflection and 0 acts at once; only turning it on waits
  for the next map.
- `r_envprobe_strength`: scales probe, planar picture and screen alike.
- `r_envprobe_emissive`: also the glow boost of SSR and of the planar compose.
- `r_planar_reflections` and `r_planar_reflections_debug`: glass and mirrors too, and the 0 to 4 clamp.
- `r_envprobe_environment`: the key is `probeLight` now.

21 of the 26 are `ARCHIVE`, the development knobs included; an archived value survives a changed default,
and the branch already changed one (the planar distance to 512). Decided (decision 4), do as the table
says:

| Cvar | Proposal |
| --- | --- |
| `r_ssr`, `r_planar_reflections`, `r_refractreflect_scale`, `r_planar_reflections_distance`, `r_envprobe`, `r_envprobe_size` | keep archived: player quality settings |
| `r_ssr_debug`, `r_planar_reflections_debug`, `r_envprobe_debug` | keep (CHEAT, not archived) |
| `r_bloom_dlight_strength`, `r_bloom_specular_strength` | keep (on `main` already); add to a cvar table |
| `r_envprobe_max`, `r_envprobe_spacing`, `r_envprobe_faces`, `r_envprobe_variants`, `r_envprobe_occlusion`, `r_envprobe_ambient`, `r_envprobe_emissive`, `r_envprobe_entities`, `r_envprobe_strength` | keep, drop `ARCHIVE` |
| `r_envprobe_blend_distance` | drop `ARCHIVE`; with B4 its value travels as a uniform, the cvar stays |
| `r_planar_reflections_blur` | remove, the blur stays on (it was an A/B switch); `PlanarReflections.#blurred` goes with it |
| `r_planar_reflections_bump` | keep, drop `ARCHIVE`: the developer's work in progress, not judged yet; name it in "For the developer" |
| `r_envprobe_parallax` | remove; `r_envprobe_debug 3` already turns parallax off. Read both paths in `envprobe.glsl` first: if mode 3 does more than the cvar did, keep the cvar unarchived and say so |
| `r_envprobe_environment` | rename to `r_envprobe_probelight` (the key is `probeLight`), drop `ARCHIVE` |
| `r_envprobe_glints` | removed with glints (B3) |

### F. Docs, plans, scripts

**`docs/reflections.md`** (accurate in substance: the cvar table, constants, names and pass order held
against the code).

- Wrong: the "No probe bound" table column and the paragraph on liquids list `r_envprobe 0` and say a
  planar picture still shows; the planar section and the code (`PlanarReflections.ts`) turn planar
  reflections off with it. Confirmed. Take `r_envprobe 0` out of those two lists.
- Wrong: `uProbeOrigin.w` is cited twice and does not exist (the shader uses `hasEnvProbe()`); the second
  mention is a stray duplicate sentence on the "Horizon" paragraph. Confirmed.
- History to cut: the intro ("what exists so far… grows with the phases"); about fourteen phase or plan
  pointers; a dozen "until…/before…/the old…" passages (the black sky until R9b2, the old Blinn-Phong
  highlight, `generateMipmap` until 2026-12-18, the first version's 10.5 ms, the story of green models,
  "the browser has not been measured since"). Keep a one-clause why where it explains the present. The
  ANGLE/Vulkan `TEXTURE_BASE_LEVEL` note is a real why: move it to the JSDoc of
  `PlanarReflections.#downsampleLevels`.
- Game specifics stated as engine facts: hellwave maps (`hw_doom`, `hw_e1m2`, `hw_village`, `lqdm1`) and
  "Hellwave's Doom pack". Label each as an example from one game, or gather the per-map numbers in one
  labeled "Measured" block. Same in `docs/browser-verification.md`.
- Measurements without date, scene or hardware: one dated "Measured on…" line per block, or move the
  numbers to the plan.
- Structure: "Known limits" sits under "Cvars and commands"; make it its own section. The roughness-0.25
  rule and the reflect mask rationale are explained here and in `docs/qsmat-format.md`; the copy rules for
  liquids and glass here and in `docs/refraction.md`. Keep each once and link.
- Add to "Known limits" whatever of A7 is confirmed on screen and not fixed.

**Other docs.**

- `README.md`: "models lit by the colors around them" is no longer true (brightness only).
- `docs/README.md`: the index entry ends "models, re-baking, liquids and SSR follow"; all exist.
- `docs/shader-chunks.md`: the `entity-lighting.glsl` row (`shininess`, "Blinn-Phong"; it is roughness and
  GGX), the `hash.glsl` row, the includes of `brush-shading.glsl`.
- `docs/frame-profiling.md`: no entries for the `screen-space reflections` sections, `env probes`, or
  `reflected picture`, which the rework plan's Documentation section promised.
- `docs/browser-verification.md`: `CAPTURE_COMMANDS` and `MOTION_VIEWPORT` are undocumented.
- American English: "grey"/`greyPicture` in `flicker.mjs`, "travelled", "towards".

**Scripts** (`scripts/renderer-capture/`).

- `placePlayer`, the Chromium GPU argument list, the page boot and the parsing of `CAPTURE_GAME` and the
  port are repeated in `capture.mjs`, `gpu-bench.mjs` and `motion.mjs`: move to `harness.mjs`.
- `paths/lamp-turn.json`, `paths/ssr-walk.json` and `views/hw_doom-reflections.json` are one game's
  coordinates in an engine directory, with history in their descriptions. Say in each and in the docs
  that they are examples for hellwave; strip the history. `views/hw_doom-reflections.json` has a
  `settings` array `capture.mjs` ignores, and a view at z 24.9 that the path file calls the old knee
  height: leave it and name it in "For the developer".
- `scripts/measure-probe-influence.mts` cites "Phase R3" and imports from `test/support/`.

**Plans.**

- `reflections-rework.md`: its Status is a 158-line diary with values later entries overturn (blur
  default, planar distance 1024, the `reflect` key). Replace it with about 20 lines: the branch and the
  id1 branch, phases done, what is next, the open list, the standing rules. Move the narrative into the
  phase log. Write the missing "What actually shipped in Phase R9d", and the Documentation and Testing
  entries for R9d's steps.
- It has 27 hard-coded paths to scratch directories outside the repository, and tells the next session to
  take scripts from one. Promote what is still needed into `scripts/` and mark the rest "scratch, not
  kept".
- `reflections.md` is superseded and says so at the top, but still lists owed browser passes and open
  questions (naming removed cvars and keys) that nobody closed. Cut its Status to the superseded note and
  one line saying which owed items the rework voided.
- Condensing (decided, section "Decisions"): keep the decisions with their reasons, every measurement with date, scene and
  hardware, the deviations and the open list. Condense the design sections for mechanisms that no longer
  exist, the 245-line turn-flicker investigation, the per-phase file lists git already holds, and the
  scratch inventories.

**What must not ride along in the PR.**

- Untracked `plans/plan-file-sync.md`: its own Status says it goes on a new branch from `main`.
- Untracked `.claude/skills/wad-texture-materials/`: separate tooling, and it still uses the old key
  `lightSpecular`. Its own change, with the key fixed.
- `source/game/hellwave/`: its own repo, correctly untracked.
- Already committed and unrelated, to name in the PR description or split out: 34 lines of personal log
  in `LLM.md` (`870901f9`), the console `reset` command with its docs and test (`f2e40cab`), and the
  flipped dynamic light direction in `brush-vertex.glsl` and `entity-vertex.glsl` (`9bffff99`), which
  changes the diffuse dynamic light of every model and brush entity. That last one reads as a fix but is
  a visible change outside reflections and needs its own before/after picture.

### G. Tests

The new tests are good where they exist: names state behavior, expected values come from geometry, and
`material-binder.test.ts` pins state leaking between materials. What to change:

- **Missing for risky logic**: everything named in A1 to A5; `PlanarReflections.Render`, `bind` and the
  no-recursion guard (after `Render` the camera, `gl.frontFace`, the bound target and the visibility
  marking are back; no picture while a mirrored view or a bake draws; a lowered budget frees targets);
  `TransparentPass.RenderSprites` leaving blending off and depth writes on; `renderWorld`,
  `renderWorldTransparentBatch`, `renderWorldTurbulentChain` and `renderEntityGlassPlane`, which no test
  calls; `#reachOf` invalidation by rotation, probe generation and model swap; which side is source and
  which target in `EnvProbeAtlas.copy`.
- **Filler by `.claude/rules/unit-tests.md`**: three registration tests in `shader-programs.test.ts`
  that copy the source's uniform list (the invariant test above them covers it); the 16-sampler rule
  tested in two files; "has the six faces" in `env-probe-faces.test.ts`; two SSR tests asserting the same
  `[[0], [0.95], [0]]` with the constant copied.
- **Replaying the call log**: `post-process-surface-outputs.test.ts` splits log lines and slices by
  position; assert each read attachment paired with its destination instead. Two SSR tests find the
  pyramid through "the texture bound before `texStorage2D`", which the `bindForUpdate` fix changes.
- **Fixtures for `test/support/`** (`writing-engine-tests` skill): the proxy program pasted in seven
  places; `createEnvProbe(overrides)`; in `brush-model-renderer.test.ts` (2218 lines) 24 entity literals,
  13 face literals and 9 copies of the GL context save and restore.
- **Placement**: `EnvProbeVariantCache` tests live in `env-probe-schedule.test.ts`; half of the
  `EnvProbes.bindEntity` describe is Glints tests; `assert.ok(Math.abs(...) < 1e-9)` where `assertNear`
  exists; one test assigns `rendererCvars.envProbe` directly instead of `patchMembers`.

## Phasing

All six in one session, in this order, each closed as "How this plan is worked" says. The order matters:
defects first while the code is as reviewed, removals before moves, tests after the code has settled,
docs and plans last so they describe the result.

- **P1: defects.** A1 to A5 and A7, each with its test. A6 goes to "For the developer".
- **P2: leftovers.** B3 (glints) first, since it removes the most; then B2, B1, B4 to B9 and section E.
  For every shader edit follow the `shader-chunks` skill's checklist as far as it goes without a browser.
- **P3: performance.** Only what section D marks safe; the rest into "For the developer".
- **P4: structure.** The three moves of section C, then `plans/reflections-structure.md`.
- **P5: tests.** Section G: fixtures first, then the missing tests, then the filler out.
- **P6: docs, scripts, plans.** Section F, including condensing the two plans. Then write the PR
  description as a draft into "For the developer" (what shipped per phase of the rework, what this polish
  changed, the unrelated changes that ride along, what was not verified in a browser). No PR is opened.

Done means: every item of sections A, B, E, F and G is done, dropped with a reason, or in "For the
developer"; the three gates are green; the phase log has six entries.

## Documentation

- P1: `docs/reflections.md` "Known limits" (the composite's clamp, and any A7 item left unfixed); JSDoc of
  the changed methods.
- P2: `docs/reflections.md` (glints out, probe data row, cvar table), `docs/qsmat-format.md` (former
  names out), `docs/shader-chunks.md` (chunk table, any amended rule),
  `.claude/skills/shader-chunks/SKILL.md` if a rule gains an exception, `docs/console.md` if it lists a
  changed cvar.
- P4: file names cited in `docs/reflections.md`.
- P6: everything in section F; `README.md`; `docs/README.md`; `docs/frame-profiling.md`;
  `docs/browser-verification.md`; both older plans.

## Testing

Per phase as listed in sections A and G. No browser pass happens in this session; what one would have
checked is collected in "For the developer": a mirror and a pane while turning (A1), a map change and a
client shutdown without a console error (A2), `r_ssr` 0 and 1 (A3), the two unconfirmed shader items of
A7, every shader edited in P2 on a map with probes, liquids, glass and models, and that models look the
same with glints gone.

## Decisions

Decided by the developer on 2026-12-18:

1. **Glints are removed** from the branch (B3).
2. **The old qsmat key names go**: rename them in the two hellwave material files and delete the shim
   with everything around it (B2).
3. **Structure**: the three cheap moves before the merge, the large splits as a follow-up plan
   (section C).
4. **The cvar table of section E** is agreed as written.

Not asked again, taken as recommended so the session can run through; the developer can overrule any of
them afterwards, and each is named in "For the developer":

- **id1** (A6): the developer pushes and merges the id1 branch; this session does not.
- **The two older plans** are condensed in P6 as section F describes: one handoff-quality
  `reflections-rework.md`, and `reflections.md` cut to its superseded note, its decisions and its
  measurements. Git has the long versions; name the commit that holds them in the phase log.
- **The flipped dynamic light direction** (`9bffff99`) stays in the branch; the PR description draft
  names it as a visible change outside reflections that still needs a before/after picture.

## Still open in the rework plan

Not this plan's work; listed so nothing is lost when the plans are condensed. Locations are in
`reflections-rework.md` unless noted.

- R9d step 4: the wrap-up and the PR. "The picture's bumps" is uncommitted and unmeasured
  (`PLANAR_REFLECTION_BUMP_LEVEL` 3 is a first guess). The cost of sprites in the mirrored view is not
  measured. The flicker walking toward a window (open question 14) was settled on 2026-12-18 (`mirrorDistort` 0.1 and
  the docs' guidance); the walk has not been measured again since the 13-tap levels, the bumps and A1
  (`scripts/renderer-capture/paths/window-walk.json`).
- Open questions 1 (more camera paths), 4 (one ray per 2 × 2 block), 6 (the unexplained difference in
  `r_envprobe_debug` 1 and 5 since R2), 7 (the first box that holds a leaf takes all its weight).
- For the developer in motion: the panes and the water, the fades and the distance; query latency in a
  real browser; glass shimmer without a temporal pass; the blur in motion.
- Entities without leafs are never PVS-culled. SSR at MSAA 4 costs about 20 to 22 ms against 9 without;
  the refraction copies under MSAA 2 to 3 ms. One-level SSR shimmer on rough floors.
- Translucent models reflect the probe only; particles, translucent models, decals, liquids and glass are
  not in a mirrored view; an entity only the reflection would show is missing.
- A brush entity's opaque reflecting surfaces without the key take the leaf at the middle of its bounds.
  A model's probes switch in one step. A crash on a map switch whose cause was not captured (R9c "Left
  open" 4): check whether A2 explains it.
- `capture.mjs` cannot capture brush entities away from the spawn, and failed 5 of 7 runs on software GL.
- `reflections.md`: the owed browser passes of its Phases 3 to 8 and 10 to 13 and its open questions,
  none marked done or void.

## For the developer

Filled in by the session as it goes: what needs eyes on a screen (scene, cvars, what should be seen), what
needs a push or a decision, what is left to measure, the two material file backups, the PR description
draft.

### Needs a push or a decision

- **id1 (A6).** `source/game/id1` points at `b6cf81b6`, which is only on id1's local branch `reflections`. Push that
  branch, merge its PR, then re-point the engine's submodule at the commit that lands on id1's `main`. Until then a
  clone of the merged engine cannot check out the submodule.
- **Material backups (B2).** `data/hellwave/materials/doom.qsmat.json.before-rename` and
  `test.qsmat.json.before-rename` hold the two files as they were before the keys were renamed (`lightSpecular` →
  `specularFactor`, `environmentLight` → `probeLight`, `reflect` → `mirrorDistort`; no value changed). Delete them once
  the materials look right.
- **`wad-texture-materials` skill (B2). Done 2026-12-18:** its table of surface types says `specularFactor` (two rows,
  was `lightSpecular`). Still untracked and still not part of this branch.
- **`r_planar_reflections_bump` (E). Done 2026-12-18 on your word:** the bumps are permanent and the cvar is removed
  (with the uniform `uPlanarReflectionBump`); `samplePlanarReflection`'s `bumped` argument and a lookup distance above
  0 still decide per draw.
- **Archived cvars dropped (E).** Eleven reflection cvars are no longer archived, but an existing `config.cfg` keeps
  them: it sets them with `seta`, which flags a variable archived again (`Cvar.Seta_f`), so the old value is applied
  and written back on every start. Delete the `seta` lines of `r_envprobe_max`, `_spacing`, `_faces`, `_variants`,
  `_occlusion`, `_ambient`, `_emissive`, `_entities`, `_strength`, `_blend_distance` and `_parallax` from your config
  (and from any player's, if it matters before release); the removed `r_planar_reflections_blur` and
  `r_planar_reflections_bump` and the renamed `r_envprobe_environment` (now `r_envprobe_probelight`) only print an
  "Unknown variable" warning. No hits for any of them in `source/game/`.

- **What not to commit with this branch (F).** The untracked `plans/plan-file-sync.md` (its own Status puts it on a
  new branch from `main`), the untracked `.claude/skills/wad-texture-materials/` (separate tooling, its own change with
  the key fixed) and `source/game/hellwave/` (its own repository). The material backups are under `data/`, which git
  ignores. Everything else in the working tree belongs to this branch, the new files under `source/`, `test/` and
  `plans/` included (`reflections-polish.md`, `reflections-structure.md`).
- **`views/hw_doom-reflections.json` (F).** Its `settings` array is ignored by `capture.mjs`, and one view stands at
  z 24.9, which the path file calls the old knee height. Left as they are: decide whether `capture.mjs` should apply the
  settings and whether the view should move to the current eye height.

- **A flaky navigation test.** Under the load of the full suite, `test/physics/navigation.test.ts`'s "a monster gets no
  path through a teleporter that only works once it was fired" once left asynchronous work running after it ended
  (`TypeError: Cannot read properties of null (reading 'value')`); it passes alone. Unrelated to reflections.

### To measure (section D, not touched)

Per-frame costs the review read and nobody measured; the project's rule is measured attribution first. Tools:
`r_speeds`, `r_bench`, `scripts/renderer-capture/gpu-bench.mjs` (`docs/frame-profiling.md`), a CPU profile with many
moving entities, a map heavy with glass.

- `EnvProbePlacement.NearestVisible` maps and sorts all probes whenever an entity moves 8 units;
  `EnvProbes.bindEntity` copies a vector per entity draw.
- Model programs run `envProbeAmbientRatio` (up to 45 `texelFetch`) and `envProbeOcclusion` per fragment though an
  entity's blend is constant over the model, also when `uEnvProbeAmbient` is 0. Candidate: blend on the CPU in
  `EnvProbes.bindEntity` and upload uniforms.
- Per-frame allocations in planar selection: `GatherCandidates`, `#choosePlanes`, `collectPlanarSurfaces` (which walks
  the visible leafs three times and builds items whose distance is thrown away), `Camera.BeginMirror`,
  `TransparentPass.PlanItemRects` (its neighbor `#copyRects` is pooled), `gl.getParameter(gl.VIEWPORT)` in
  `PlanarReflections.Render`.
- `RenderTarget.#setDrawBuffers` allocates an array on every call (cache by count, at most 8).
- `FrameUniforms.Upload` runs per mirrored view and per bake face too, and parses the fog color string each time.
- The MSAA resolve re-wires the scene framebuffer about 20 times per resolve and runs twice a frame; a
  single-attachment resolve framebuffer per scene texture would remove that and the public-for-tests
  `_resolveMSAAColorAttachment`.
- Each glass plane item repeats the whole entity setup (program, lighting, about ten uniforms).
- Owed since the first plan (`reflections.md`, closed 2026-12-18 with these carried here): the cost of a bake face and
  of `r_envprobe_parallax`, never measured.

### PR description draft (`reflections` → `main`)

Not opened; the developer opens it after pushing id1 (above) and committing the working tree. Adjust as needed.

> **Reflections: probes, planar pictures and screen-space reflections**
>
> Surfaces reflect their surroundings, opt-in per material (`reflectivity`, `roughness`, `reflectmask`,
> `mirrorDistort`, `probeLight` in `.qsmat.json`) and per map for liquids (`_qs_waterreflection`). How it works, the
> cvars and the known limits: `docs/reflections.md`.
>
> **What ships**
>
> - **Materials:** roughness and reflectivity with GGX highlights; a reflection mask; the reflection of the
>   surroundings is the specular of a lightmapped surface where a probe is bound (as in FTE, DarkPlaces and Source).
> - **Reflection probes:** placed from `env_cubemap` entities or automatically, baked at runtime one face a frame into
>   an atlas of octahedral layers with per-texel distances (parallax correction), re-baked when a lightstyle they see
>   changes its brightness, with the last light states kept per probe. Each pixel weighs up to eight probes by their
>   influence boxes; specular occlusion from the static light.
> - **Models** take the nearest probes that see their lighting point for their reflection, and the shape (not the
>   color) of their ambient light from the probes' ambient cubes.
> - **Planar reflections** of liquids and of glass and mirrors with `mirrorDistort`: up to `r_planar_reflections`
>   mirrored views a frame (oblique near plane, PVS of the plane's leafs, occlusion queries for hidden planes, fades,
>   a distance limit), blurred by roughness, with sprites and the player's own body and weapon in them.
> - **Screen-space reflections** (`r_ssr`): a screen pass over opaque surfaces (depth pyramid, GGX-sampled march,
>   temporal pass, composite) and a forward march for liquids and glass through the same pyramid.
> - **Developer tools:** `r_envprobe_debug`, `r_ssr_debug`, `r_planar_reflections_debug`, `r_envprobe_list`, the
>   profiler sections (`docs/frame-profiling.md`), `scripts/renderer-capture/` (`motion.mjs`, `flicker.mjs`,
>   `gpu-bench.mjs`), `scripts/measure-probe-influence.mts`.
>
> The branch went through a first design (Phases 0 to 14, `plans/reflections.md`, superseded) and a rework (R0 to
> R9e, `plans/reflections-rework.md`) that replaced last frame's SSR with this frame's, the cube maps with the atlas,
> added influence boxes and the planar reflections. A polish pass before this PR (`plans/reflections-polish.md`) fixed
> defects found in review (the mirrored view a frame late, GL handles across a shutdown, SSR targets kept while
> unused, stale kept bakes, a frozen planar picture), removed the glints, renamed three qsmat keys
> (`lightSpecular` → `specularFactor`, `environmentLight` → `probeLight`, `reflect` → `mirrorDistort`; the hellwave
> materials renamed with them, no shim), removed `r_planar_reflections_blur`, renamed `r_envprobe_environment` to
> `r_envprobe_probelight`, made the planar picture's bumps permanent (`r_planar_reflections_bump` removed), archived
> only the player's quality cvars, and split three modules out
> (`PlanarSelection`, `SceneCopyPlan`, `BrushEnvProbeWorld`; larger splits follow in `plans/reflections-structure.md`).
>
> **Riding along, unrelated to reflections**
>
> - `9bffff99` flips the direction of the dynamic light in `brush-vertex.glsl` and `entity-vertex.glsl`. It reads as
>   a fix, but it changes the diffuse dynamic light of every model and brush entity: a visible change outside
>   reflections. Before/after picture: (to add).
> - `f2e40cab`: the console's `reset` command, with its docs and test.
> - `870901f9`: 34 lines of personal log in `LLM.md`.
>
> **Needs the id1 change**: `source/game/id1` points at id1's `reflections` branch (`env_cubemap`, the key renames);
> merge that first and re-point the submodule.
>
> **Verification:** typecheck, ESLint and the unit tests are green. The rework was verified phase by phase on the GPU
> by the developer (Radeon 890M); the polish pass was **not verified in a browser** (its screen checks are listed in
> `plans/reflections-polish.md`, "Needs eyes on a screen"). Configs with `seta` lines of the cvars no longer archived
> keep their old values (same section, "Archived cvars dropped").
>
> 🤖 Generated with [Claude Code](https://claude.com/claude-code)

### Needs eyes on a screen

- **A1, the mirrored view a frame late.** Any map with a mirror or a reflecting pane and with water (hellwave's
  `hw_doom` panes, for example), `r_planar_reflections 1`: turn on the spot in front of a mirror and in front of a pool.
  The picture should turn with the view, no lag of a frame. Then walk toward a window as in the rework plan's "R9d step
  2" and see whether the flicker it measured changed (a guess that the lag was part of it, nothing more).
- **A2, shutdown.** Load a map with probes, change the map, then quit the client (or reload the page's client):
  no console error from a `gl.shutdown` handler, and nothing after it skipped (the console's last lines of a clean
  shutdown as before).
- **A3, SSR targets.** `r_ssr 1`, look at a reflecting floor; `r_ssr 0`; `r_ssr 1` again: the reflection comes back as it
  was, after a frame or two of history. With `r_envprobe 0` and back the same. GPU memory (the browser's task manager)
  drops by roughly 40 MB at 1080p while `r_ssr` is 0.
- **A4, stale bakes.** `r_envprobe_variants 4`, a map with switched lights; `r_envprobe_rebake`, then change
  `r_envprobe_emissive`: `r_speeds 2`'s probe memory (or `r_envprobe_list`) stays at one layer per probe plus the kept
  variants, it does not grow by one bake per probe each time.
- **A5, the frozen picture.** A map whose only reason to capture the scene is its liquids, `r_drawturbulents 0` for a
  frame, or any way that turns the capture off while a pool is in view, then back: no frozen picture of the pool, and
  the mirror's picture returns with its fade.
- **A7, shaders.** Each on a map with probes, liquids, glass and models:
  - `ssr-march.frag`: the first and last pixel columns and rows of a reflecting floor in SSR (`r_ssr 1`,
    `r_ssr_debug` as useful): no black or wrong reflection along the screen's edges.
  - `turbulent.frag`, the lifted march: `r_planar_reflections 0`, a pool seen at a shallow angle, `r_ssr` 0 against 1:
    no dark or wrong patches on the waves where they face away (the ray used to go under the water there).
  - `brush-shading.glsl` and `turbulent.frag`: `r_planar_reflections_debug 1`: a mirror or pane with a picture shows the
    mirrored scene alone and nothing else changes; a liquid without a picture is now drawn normally (it was black);
    with `r_ssr 1` no dark patch on a debugged mirror (the screen subtracted a share the color no longer held).
  - `envprobe.glsl` `boxProjectedDirection`: a reflecting floor or wall seen exactly along an axis (yaw 0, 90, 180,
    270, pitch 0): no speck or streak where a reflected component is exactly 0.
  - `brushDisplayColor` clamps before the gamma: glass with `r_ssr 1` over a bright probe: no NaN-black specks.
- **Owed since the first plan** (`reflections.md`, its Status): specular occlusion's strength and curve on a real GPU
  (a dark corner beside a lit room, `r_envprobe_occlusion` 0 against 1); whether glow should count in the ambient cube
  at its `r_envprobe_emissive` boost (a model beside a glowing panel, `r_envprobe_debug 4`); the parallax steps and
  the level the distances are read at (`r_envprobe_debug 5`, walking along a bumpy floor); a material with
  `reflectivity` 0 and a lamp reflected at its true brightness, with `r_bloom` 0 and 1.
- **The composite's clamp (A7, unconfirmed, not changed).** A lamp in a probe seen on a reflective floor,
  `r_envprobe_emissive` above 1, `r_ssr` 0 against 1: look for a dark patch where the highlight was. If it shows, the
  candidate fix is to fade the swap of `ssr-composite.frag` where the stored reflection is at 1. Described under "Known
  limits" in `docs/reflections.md`.

## Phase log

One entry per phase: what was done, what was dropped and why, the state of the three gates, and the line
"not verified in a browser".

### P1: defects (2026-12-18)

Done:

- **A1.** `Camera.UpdateView()` derives the view vectors and the matrices together; `UpdateViewVectors` and the public
  `UpdateMatrices` are gone (the latter is `#updateMatrices`). `ScreenFrame.Prepare`, `Camera.EndMirror` and the probe
  baker call it; `R.SetupGL` no longer derives the matrices. Nothing between `Prepare` and `SetupGL` reads a rotation
  derived elsewhere: the baker restores through `UpdateView`, the view model only changes the projection. Tests: the
  rotation turns with the vectors after one call; a mirrored view right after a turn looks along its mirrored forward
  vector. The first-frame case (`viewMatrix` null) is covered by the same move.
- **A2.** `EnvProbeAmbient.Forget()` and `EnvProbeBaker.Forget()` drop their handles; `gl.shutdown` calls them, `Clear()`
  frees and then forgets. `EnvProbeAtlas.free()`'s JSDoc corrected. The meter (`EmissionMeter`) is left for B3, which
  removes it. Tests: a `gl.shutdown` with a readback in flight / a kept bake throws nothing and deletes nothing.
- **A3.** `ScreenSpaceReflections.Run()` frees its targets in the frame without reflection outputs (`#free`, was the
  public `Shutdown`); `PlanarReflections.Shutdown()` and `PlanarOcclusion.Shutdown()` deleted (no caller; tests use
  `invalidate()` and the `gl.shutdown` event). Tests: going without outputs deletes the five targets once and makes them
  anew; `gl.shutdown` drops them without deleting and the next context makes new ones with no history.
- **A4.** `EnvProbeVariantCache` marks invalidated variants `stale` (no renamed signatures); `spare()` hands them back
  first whatever the limit, the shown one first so the new bake goes over it in place; `contains()` ignores stale ones so
  a stale shown bake is never copied out. Tests in `env-probe-schedule.test.ts` and one in `env-probe-baker.test.ts`: a
  glow change with variants 4 keeps one layer.
- **A5.** `PlanarReflections.Render` treats a frame that is not captured as budget 0 (fades end, targets freed), and
  `R.RenderScene` calls it unconditionally. A harness for `Render` in `planar-reflections.test.ts` (reused in P5) with
  two tests.
- **A7**, all items: the border normal of `faceNormalFromDepth`; `liftAboveFace` in `ssr-trace.glsl` with
  `HORIZON_MARCH_LIFT` moved there, used by the screen march, glass and now liquids; the composite's clamp described
  under "Known limits" and in "For the developer", not changed; `r_planar_reflections_debug 1` zeroes the reflection
  output and liquids without a picture stay as they are (as panes did), `brushDisplayColor` clamps before `pow`;
  `boxProjectedDirection`'s sign of 0; the pyramid bound with `bindForUpdate` (three places); the scene samplers
  released after the march, the composite and the forward march's picture (test); `EnvProbeAmbient.Poll` oldest first
  (test); `AssignBatches` takes the lowest leaf that has a probe (tests); `HasRefractingMaterials` uses
  `#isRefractingMaterial` (test); `r_refractreflect_scale` clamps NaN and 0 to the minimum (`#scaleOf`); both bloom
  scales through the resolver (test); `c_entities` counts the view's entities only and the occlusion boxes no longer
  count as brush draws (the mirrored view's draws still count: they are work of the frame, said in `RenderStats`); a
  test for the `stackable && stacked` depth resolve; the attached-body limit in `getHiddenBodyEntities`' JSDoc.
- The recording context knows `CW` and `CCW`.

Dropped: the `console.assert` for an effect whose program has `tDepth` but does not list the depth texture (A7,
"consider"): the effect's program is not reachable from `PostProcess` without a new accessor on every effect, for an
invariant the new test pins on the one path that needs it.

Left for the developer: A6 and the screen checks above.

Gates: `npm run typecheck` 0 errors, ESLint clean on every touched file, `npm test` 3883 passing.

Not verified in a browser.

### P2: leftovers and cvars (2026-12-18)

Done:

- **B3.** Glints removed: `Glints.ts`, `GlintSources.ts`, `EmissionMeter.ts`, `include/glints.glsl`,
  `emission-measure.frag`/`.vert`, `r_envprobe_glints` and their three test files. The last commit that has them is
  `fe40fb71` (`Glints.ts` last changed in `32340c6e`).
- **B2.** The shim of the old qsmat keys is gone from `QSMatLoader`; the two hellwave material files were backed up and
  their keys renamed (see "For the developer"); docs and tests use the new keys only.
- **B1** (confirmed: every BSP loader sets `face.plane`). A brush entity's glass refracts only through the items of its
  planes: `#refractsOwnGlass`, `#hasRefractingGlass`, `#refractsGlassChain` and the entity's own refracting draw are
  gone; `refractionOfEntity` and `entityMarchesScreen` answer for liquids only. Tests rewritten for the per-plane path,
  one new on a built model.
- **B4.** The data row is 9 texels (`EnvProbeData.ts`'s `PROBE_DATA_TEXELS`, which also ends the atlas ↔ default
  textures import cycle); the blend distance travels as `uEnvProbeBlendDistance`, written by `EnvProbes.bind` from the
  value the map was placed with, not the cvar's current one (test). `uEnvProbeAmbient` lives in `entity-lighting.glsl`
  and is written by `bindEntity` only.
- **B5.** `BrushModel.collectLeafsOfBox` serves the probes, the client's entity linking and the BSP38 portal areas (the
  server's `ServerArea` walk is kept: a 16-leaf cap and the server realm). `SavedDrawState` (new, tested) saves and
  restores target, viewport, switches and depth mask for the baker and the ambient measurement; SSR restores its
  viewport from `PostProcess` instead of `getParameter`. One `#format()` in the baker, the LDR message printed once.
  `limits.lightstyles` replaces the literal 64 (schedule, placement, `LightStyles`). `RankBySize` runs once per map;
  `EnvProbePlacement.Sites` serves the engine and `measure-probe-influence.mts`. `#movedPlane` gone (the reach's plane);
  one `#beginBrushProgram` for the six brush passes. GLSL: `scene-readback.glsl`, `scene-radiance.glsl`,
  `math-constants.glsl` and `pixelSizePerDepth` collect what five programs repeated; `ggxLobe` delegates to
  `ggxLobe4`. The `LUMINANCE` literals of the baker's `#lightAt` stay: with the meter gone it is the only copy left.
- **B6.** The liquid reflection is resolved once per map value; `ssrWeightFade` inlined; `planarReflectionDebugView()`
  shared; `Camera.#clipPlane` private. Removed test-only publics: `EnvProbeVariantCache.count`,
  `EnvProbeSchedule.isDirty`, `EnvProbes.probesOfBatch`; `PLANAR_REFLECTION_UNIFORMS` un-exported; the optional
  parameters of `GatherCandidates`/`SelectPlanes` made required. `flicker.mjs`'s unused `flicker()` and
  `differencePicture()` deleted, its JSDoc typed. `PlanarReflections.Covers` is left for P4's move,
  `TransparentPass.CollectSprites` for P5.
- **B7.** `#bindEntityChainPlane` (the chain-plane binding of the opaque loop, now always unbound at its end); the
  refraction fade computed in one place (`TransparentPass.MayMarchScreen` no longer sets it);
  `EnvProbes.probesOfLeafs`; `ENV_PROBE_BAKE_UNIFORMS` moved to the baker; `Automatic` no longer mutates its parameter;
  `#rankCandidates` typed; `forEach` gone; `ScreenSpaceReflections.wanted` a getter.
- **B8.** Every comment of the list fixed against the code; plan citations in source, shaders and comments replaced by
  the fact (none left under `source/engine/`); the bounds notes added to `#nearestOfBox`, `#farthestOfBox` and
  `TransparentPass.#liesBehind`. The long lines left in `EnvProbeBaker.ts`/`EnvProbeAtlas.ts` are code, not joined
  comments.
- **B9.** `precision highp sampler2DArray` moved from `envprobe.glsl` into the four model programs (the brush programs
  and `turbulent.frag` had it); `boxProjectedDirection` selects instead of returning early; the parallax loop's two exits
  and the uniform early return commented; `envProbeOcclusion` branchless; `ssr-composite.frag`'s debug chain a
  `switch`. The small gathers of the `ssr-*` passes stay loops: their taps are more than a read and a weight, and the
  exception is now written into the `shader-chunks` skill (rule 4).
- **E.** Texts of `r_envprobe` (master switch, 0 at once), `r_envprobe_strength`, `r_envprobe_emissive`,
  `r_planar_reflections` and `_debug` fixed. `ARCHIVE` dropped per the table; `r_planar_reflections_blur` removed (the
  blur is always on, `#blurred` and `uPlanarReflectionBlur` gone); `r_envprobe_environment` renamed
  `r_envprobe_probelight`; the two bloom cvars added to the table in `docs/reflections.md`, with a line on which cvars
  are archived. `docs/console.md` lists none of them. No hits in `source/game/`.

Dropped or kept with a reason:

- `r_envprobe_parallax` **kept** (unarchived): `r_envprobe_debug 3` also turns the box projection off, so it does more
  than the cvar did. The cvar table says so.
- `EnvProbeAtlas.array` kept public: `docs/browser-verification.md` reads it from the page.
- A test for `flicker.mjs`: importing a script from a test pulls it into the TypeScript project, which ESLint's
  `allowDefaultProject` for `scripts/*/*.mjs` then refuses; the helpers it would have tested had no caller and are
  deleted instead.

Left for the developer: the backups, the skill's stale key, `r_planar_reflections_bump`, stale archived cvars (above).
Screen checks for P2's shader changes: the same scenes as A7's (`envprobe.glsl`: a reflecting floor in a probe's box,
`r_envprobe_parallax` 0 and 1, `r_envprobe_occlusion 1` in a dark corner; `ssr-composite.frag`: `r_ssr_debug` 1 to 3),
and a pane with `mirrorDistort` and a rough material: the picture blurs by roughness as before (the blur was already on
by default).

Gates: `npm run typecheck` 0 errors, ESLint clean on every touched file (55), `npm test` 3845 passing (fewer than P1's
3883: the glint, emission meter and removed test-only tests went with their code).

Not verified in a browser.

### P3: performance, the safe items (2026-12-18)

Done (each the same result computed once instead of several times, or data nobody read):

- **Baker priority.** `EnvProbeBaker.Step` decompresses the view leaf's PVS once and hands it to `#priority` for every
  dirty probe the schedule ranks.
- **Mirror visibility.** `PlanarReflections.#visibilityOf` keeps the union of a mirror's PVS by its list of leafs, for
  the frame and the next one (two maps swapped each frame, so it never holds more than two frames' planes);
  `invalidate()` empties it. Test: one PVS read over four frames of one mirror, again after `invalidate()`.
- **Ambient readback.** `EnvProbeAmbient.Poll()` returns the arrays that received a result; the baker writes the rows
  of the probes that show one of them (`#writeMeasuredRows`), and the uniforms again only then. A landed cube of a kept
  variant writes nothing: its row is written when it is shown, as before. `EnvProbeAtlas.writeRow` fills one reused
  array. Tests: only the probe's own row is written; nothing for a cube no probe shows.
- **`brush-shading.glsl`** reads the specular occlusion once, beside the probe blend, inside the same uniform test.
- **`ssr-trace.glsl`** tests the gap and the far plane before it rebuilds the scene's point for the own-plane test;
  same hits, fewer reconstructions per level-0 candidate.

The rest of section D is under "To measure" in "For the developer".

Dropped: none.

Left for the developer: the screen checks of the two shader changes, which should change no pixel: a reflecting floor
with `r_ssr 1` (`r_ssr_debug 1` and 3 as before), and a world surface with `probeLight` and `r_envprobe_occlusion 1`.

Gates: `npm run typecheck` 0 errors, ESLint clean on every touched file, `npm test` 3847 passing. One full run failed
in `test/physics/navigation.test.ts` ("a monster gets no path through a teleporter that only works once it was
fired" left asynchronous work running after it ended, which then read a cleared cvar); it passed alone twice and in
the next full run. Not touched by this branch's work: a flake under load, named in "For the developer".

Not verified in a browser.

### P4: structure (2026-12-18)

Done, moves only, no behavior change:

- **`scene/PlanarSelection.ts`**: `Budget`, `SamePlane`, `GatherCandidates`, `SelectPlanes`, `AdvanceFades`,
  `FadeRange`, `Covers`, the box distances, their constants and the types (`PlanarSurface`, `PlanarCandidate`,
  `PlanarFade`, `PlanarFadeRange`). `PlanarOcclusion` now imports `PlanarSelection`, which imports only types from it:
  the `PlanarOcclusion` ↔ `PlanarReflections` cycle is gone. `PlanarReflections.ts` is 634 lines (was 949). Their
  tests moved to `test/renderer/planar-selection.test.ts`; `planar-reflections.test.ts` keeps the `Render` harness.
- **`scene/SceneCopyPlan.ts`**: `PlanSceneCopies`, `PlanItemRects`, `PlanCopyRects`, `SharesCopy`, `#planeOf`,
  `#liesBehind`, `REFRACTION_MAX_SHIFT` and `PLANE_SIDE_EPSILON`. It reads `TransparentKind` from `TransparentPass` at
  call time only (an import cycle that builds nothing at load). Tests in `test/renderer/scene-copy-plan.test.ts`.
- **`lighting/BrushEnvProbeWorld.ts`**: the world adapter and `EnvProbeCollision`; the script imports it alone. Its
  test is `test/renderer/brush-env-probe-world.test.ts`; the world it and `env-probes.test.ts` build is in the new
  `test/support/probeWorldModel.ts`.
- Docs follow: `docs/reflections.md` and `docs/refraction.md` ("Code" and the names in the text),
  `docs/shader-chunks.md` (`REFRACTION_MAX_SHIFT`'s twin).
- [reflections-structure.md](reflections-structure.md) written from section C's follow-up list (Status: not started,
  new branch from `main` after the merge); the list here is replaced by the link.

A slip on the way, put right: writing the support file first overwrote the existing `test/support/envProbeWorld.ts`
(the stand-in world of the placement tests). It was restored from `HEAD`, whose content matched what the session had
read from it earlier (no uncommitted change of it was on record), and the new helpers went into
`probeWorldModel.ts` instead. `git diff test/support/envProbeWorld.ts` is empty.

Dropped: none. `PlanarReflections.Covers` stays public as `PlanarSelection.Covers` (pure, tested on its own), which is
what B6 wanted for it.

Left for the developer: nothing new; the moves change no pixel.

Gates: `npm run typecheck` 0 errors, ESLint clean on every touched file, `npm test` 3847 passing.

Not verified in a browser.

### P5: tests (2026-12-18)

Fixtures first (`test/support/`):

- `createNamingProgram(identifier)` in `recordingContext.ts`: the proxy program whose every member is its own name,
  pasted in seven places before (planar occlusion, planar reflections, SSR, the baker, the ambient readback, the brush
  renderer twice).
- `createEnvProbe(overrides)` in the new `envProbe.ts`, used by `env-probes.test.ts` and `env-probe-baker.test.ts`.
- `installGlContext(gl)` in `glEvents.ts` (makes a context the global one and announces it, returns the undo): the
  nine copies of the save and restore in `brush-model-renderer.test.ts` use it.
- `createBrushEntity(model, placement)` in the new `brushEntity.ts`: 18 of the brush renderer test's 24 entity
  literals; the six left are stand-ins with members of their own (`drawnAt`, empty ones). A module-level
  `createFlatFace(texture, plane, planeBack)` replaces `createWaterFace` and two local `createFace` helpers.

The missing tests:

- A1 to A5 got theirs in P1.
- `PlanarReflections.Render` (`planar-reflections.test.ts`): puts back the camera, `gl.frontFace`, the bound target,
  the viewport and the view's visibility marking; draws the mirrored view mirrored and flagged, and a draw inside it
  gets no picture; a lowered budget frees the pictures it no longer allows and draws none.
- `TransparentPass.RenderSprites` for a mirrored view (`transparent-collect.test.ts`, replacing the tests of
  `CollectSprites`, now private): far to near, nothing with `r_drawentities 0`, blending off and depth writes on
  afterwards.
- `renderWorld` (opaque chains only, a run of mirrors on one plane binds its picture once and takes it away after),
  `renderWorldTransparentBatch` and `renderWorldTurbulentChain` (each its own probes and plane picture, a skipped
  material draws nothing), `renderEntityGlassPlane` (its own plane's glass alone): the describe with the draw harness
  in `brush-model-renderer.test.ts`, renamed "draws of chains and batches".
- `#reachOf` found again when the same entity turns in place, gets another model, and after `EnvProbes.Clear()` (the
  next map), through `collectPlanarSurfaces`.
- `EnvProbeAtlas.copy`: the new `env-probe-atlas.test.ts` replays the blits (bake to atlas layer, atlas layer to bake,
  per level) and checks the target bound before is bound again.

Filler out, logs read by meaning:

- `shader-programs.test.ts`: "creates programs", the 16-sampler test, and the two registration tests copying a
  uniform list. `shader-library.test.ts` keeps one sampler rule: no stage of any program samples more than 16
  textures, an array counted by its length.
- "has the six faces" out of `env-probe-faces.test.ts`.
- The two SSR tests of the history weight assert its sign per pass (`[false, true, false]`), not the copied 0.95; the
  pyramid is found as the texture attached at level 1, not "the texture bound before `texStorage2D`".
- `post-process-surface-outputs.test.ts` replays the resolve per blit (`replayResolve`, `listAttachments`): each read
  attachment with its destination, instead of log lines sliced by position.
- `EnvProbeVariantCache`'s tests moved to `env-probe-variant-cache.test.ts`; the `assert.ok(Math.abs(...) < 1e-9)` in
  the baker and ambient tests are `assertNear`.

Dropped: "one test assigns `rendererCvars.envProbe` directly": no such assignment is left in `test/` (every one goes
through `patchMembers`). "Half of the `EnvProbes.bindEntity` describe is Glints tests": went with the glints in P2.

Left for the developer: nothing new.

Gates: `npm run typecheck` 0 errors, ESLint clean on every touched file, `npm test` 3854 passing.

Not verified in a browser.

### P6: docs, scripts, plans (2026-12-18)

Done:

- **`docs/reflections.md`**: `r_envprobe 0` taken out of the "No probe bound" column and the liquid paragraph (it
  turns planar pictures off too, `PlanarReflections.ts`); both `uProbeOrigin.w` mentions out (`hasEnvProbe()`); the
  intro, every plan and phase citation, and the "until…/the old…" passages rewritten as the present with a one-clause
  why where it explains something; the ANGLE/`TEXTURE_BASE_LEVEL` note moved to the JSDoc of
  `PlanarReflections.#downsampleLevels`; every hellwave map labeled as an example from that game; each measurement
  block dated (scene and GPU named where they were recorded); "Known limits" is its own section; the roughness-0.25
  rule kept in `qsmat-format.md` only and linked; the probe data size corrected to 144 bytes (nine texels).
- **Other docs**: `README.md` (models take brightness, not color), `docs/README.md` (the index entry),
  `docs/shader-chunks.md` (`entity-lighting.glsl` with its GGX signature, `hash.glsl` and its users, the includes of
  `brush-shading.glsl`, the removed `uPlanarReflectionBlur`), `docs/frame-profiling.md` (`screen-space reflections`,
  `reflected picture`, `env probes`), "towards" in `qsmat-format.md` and two shader comments.
- **Scripts** (by a subagent, then read here): `harness.mjs` holds the shared `parseArguments`,
  `chromiumArguments`, `openClient`, `loadMapInNoclip`, `placePlayer`, `collectConsoleLog` and `GAME`; the differences
  between the copies are options (`serverThread`, the GPU switch), `gpu-bench.mjs` pins its camera after
  `placePlayer`. The three hellwave path and view files say they are examples for that game, without history;
  `flicker.mjs` says gray; `measure-probe-influence.mts` without its plan citation, its import from `test/support/`
  explained (as `measure-bsp-memory.mts` does). `docs/browser-verification.md` documents `CAPTURE_COMMANDS` and
  `MOTION_VIEWPORT`, labels the hellwave examples and dates its measurements. **None of the scripts was run** (no
  browser): checked with `node --check`, ESLint, an import of `harness.mjs` and reading.
- **`plans/reflections-rework.md`** condensed from 3498 to 1052 lines (by a subagent, then read here): a 30-line
  Status, decisions with values overturned later marked in place, the turn-flicker investigation in about 50 lines,
  the missing "What actually shipped in Phase R9d" and its Documentation and Testing entries, the uncommitted "picture's
  bumps" entry kept; every item of "Still open in the rework plan" above is in its "Still open" list. The 26 scratch
  paths are marked "scratch, not kept"; the one still needed, the walk toward the window, is promoted untested as
  `scripts/renderer-capture/paths/window-walk.json`. It is longer than the hoped-for 900 lines because the
  measurement tables stay, as decided.
- **`plans/reflections.md`** condensed from 3474 to 254 lines: the superseded note, the owed items closed (void
  where the rework replaced what they were to check; the still-owed ones carried into "For the developer"), the
  decisions with their reasons, the measurements.
- **The long versions of both plans are in git at `fe40fb71`** (the rework plan's uncommitted bump entry survives in
  the condensed file).
- The PR description draft and "what not to commit" are in "For the developer"; this plan's Status is updated.

Corrected in this plan on the way: `r_planar_reflections_bump` was judged by the developer (mode 1); twelve cvars,
not eleven, lost the archive flag; open question 14 was settled, only the walk is unmeasured.

Dropped: "add to Known limits whatever of A7 is confirmed on screen and not fixed": nothing was confirmed on screen
(no browser); the composite's clamp is there as unconfirmed. The copy rules of liquids and glass are only in
`docs/refraction.md` already: nothing to merge.

Left for the developer: the `views/hw_doom-reflections.json` `settings` array and its view at z 24.9; the owed checks
of the first plan; the PR.

Gates: `npm run typecheck` 0 errors, ESLint clean on every touched file, `npm test` 3854 passing.

Not verified in a browser.

### After P6: the bumps made permanent (2026-12-18, the developer's word)

`r_planar_reflections_bump` and its uniform `uPlanarReflectionBump` removed (`RendererCvars`, `PlanarReflections.bind`,
`planar-reflection.glsl`, the three program lists in `ShaderPrograms.ts`); `samplePlanarReflection` adds the bumps
wherever its caller passes `bumped` and the lookup distance is above 0 (a pane or mirror with `mirrorDistort`, never a
liquid), as the cvar's default did. Docs (`reflections.md`, `shader-chunks.md`), the tests that patched the cvar and
both plans follow. No pixel should change at the old default.

### Handoff check (2026-12-18, a later session)

The tree matched this plan: no drift since P6, id1 at `b6cf81b` on its local `reflections` branch, the untracked files
those named above. Gates: `npm run typecheck` 0 errors, ESLint clean on every changed and new script file,
`npm test` 3856 passing. The `wad-texture-materials` skill's stale key fixed (see "For the developer"). Nothing else
was left for a session without a GPU run, a commit or a push.

Committed with the developer's yes as `46005e38` on `reflections` (not pushed).

**Console-only browser pass** (the developer's yes; `browser-ui-verification`, headless Chromium on software GL,
build of `46005e38`, hellwave over librequake): `hw_doom` loaded and ran 15 s; `r_ssr`, `r_envprobe` and
`r_planar_reflections` each 0 and back to 1; a map change to `hw_aitest` and back; `Host.Shutdown()` once (it
publishes `gl.shutdown`). No console error, no page error, no GL error, no "Unknown variable" warning; only 404s of
optional assets (music, model skins, sounds) and a software-GL driver performance notice. This covers A2 (no
`gl.shutdown` handler throws) and that the toggles of A3/A5 run without errors. **The look was not checked** (no
pixel comparison, no real GPU): every item of "Needs eyes on a screen" stays open.
