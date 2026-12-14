#!/usr/bin/env node
/**
 * Measures how much the picture flickers while the camera moves: replays a camera path at a fixed step per frame on
 * a map, reads every frame back at quarter size and computes, per cell of an 8 x 6 grid, the mean absolute second
 * difference over time, |f(t+1) - 2 f(t) + f(t-1)|. Steady motion adds little to it, a pop adds a lot. It runs the
 * path under four settings (`r_ssr` on and off, `r_envprobe` on and off), with the game paused and the client clock
 * pinned and once more with the game running, so the numbers say which layer flickers. See
 * docs/browser-verification.md, section 8.
 *
 * Usage:   node scripts/renderer-capture/motion.mjs <distDir> <outDir> <pathFile> [port]
 *
 * - `<distDir>` is a production browser build, `<pathFile>` a JSON file of `paths/` (the map, the step per frame, the
 *   points of the walk), `<outDir>` receives `motion.json` and, per run, the first frame and the worst frames with the
 *   picture of their second difference.
 * - It is served on `[port]` (default 3131) with `/qfs/*` proxied to a running dedicated server, which is left alone.
 *   `DEDICATED_PORT` overrides its port (default 3000), `CAPTURE_GAME` names the mod, `id1` when left out.
 * - `MOTION_GPU=1` runs on the real GPU (`--use-angle=vulkan`) instead of software GL. The numbers differ a little
 *   between the two, so compare only runs of one kind. The GPU runs flat out: one run at a time.
 * - `MOTION_MODES` is a comma-separated list of `paused` and `running` (both when left out), `MOTION_VIEWPORT` the
 *   size as `<width>x<height>` (default 960x600), `MOTION_SCALE` the factor the frames are reduced by when read
 *   back (default 4, quarter size; 1 reads full size, which sees the per-pixel crawl that the box filter averages away).
 *
 * The page runs its server in-thread (`?serverthread`) because the player has to stand at the start of the path: the
 * server sends the entities around the player, so a camera moved on the client alone sees the map without its brush
 * entities. The camera and the view model are then moved by the script, frame by frame, and nothing else moves in a
 * paused run. A running game also shows what moves by itself (lightstyles, probe re-bakes, liquids and sky), which is
 * why both are measured.
 *
 * The page code names the engine members it touches in `installMotion()`; when a refactor moves one, that is the one
 * place to teach (see capture.mjs).
 */
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { chromium } from 'playwright';

import { FlickerAccumulator, differenceMask, enlarge, encodePng, luminance, maskedFlicker, meanDifference, packBrightness } from './flicker.mjs';
import { createConsole, startServer } from './harness.mjs';

const [distDir, outDir, pathFile, portArgument = '3131'] = process.argv.slice(2);

if (distDir === undefined || outDir === undefined || pathFile === undefined) {
  console.error('usage: node scripts/renderer-capture/motion.mjs <distDir> <outDir> <pathFile> [port]');
  process.exit(2);
}

const GAME = process.env.CAPTURE_GAME ?? 'id1';
const USE_GPU = process.env.MOTION_GPU === '1';
const MODES = (process.env.MOTION_MODES ?? 'paused,running').split(',');
const [VIEWPORT_WIDTH, VIEWPORT_HEIGHT] = (process.env.MOTION_VIEWPORT ?? '960x600').split('x').map(Number);

// the factor the frames are reduced by when read back (4: quarter size), and the grid the metric is taken over
const SCALE = Number(process.env.MOTION_SCALE ?? 4);
const GRID = { columns: 8, rows: 6 };

// a fixed point in time: where lightstyles and entity animation are read from while the game is paused
const PINNED_CLIENT_TIME = 5000.25;

// console notify lines run in real time and have to be gone before the first frame that counts
const SETTLE_MS = 4500;

// how many of the worst frames are written out per run
const WORST_FRAMES = 3;

// the layers the matrix switches, probes on first: turning probes off during a bake would leave a map without them
const SETTINGS = [
  { name: 'ssr on, probes on', commands: ['r_envprobe 1', 'r_ssr 1'] },
  { name: 'ssr off, probes on', commands: ['r_envprobe 1', 'r_ssr 0'] },
  { name: 'ssr on, probes off', commands: ['r_envprobe 0', 'r_ssr 1'] },
  { name: 'ssr off, probes off', commands: ['r_envprobe 0', 'r_ssr 0'] },
];

// The masks every run is also measured in, made per frame from two runs of the same mode at the same step: the pixels
// whose brightness the layer changes by more than MASK_THRESHOLD levels (of 255). The probe mask is where a probe is
// seen at all (since Phase 14 of plans/reflections.md the probe is the specular of every lightmapped surface, so it
// covers most floors and walls), the SSR mask where SSR changes the picture.
const MASKS = [
  { name: 'probe', on: 'ssr off, probes on', off: 'ssr off, probes off' },
  { name: 'ssr', on: 'ssr on, probes on', off: 'ssr off, probes on' },
];
const MASK_THRESHOLD = 2;

// how many bytes of frames one call into the page returns at most (a full-size path is too long for one message)
const BATCH_BYTES = 48 * 1024 * 1024;

const walk = JSON.parse(fs.readFileSync(pathFile, 'utf8'));

// `MOTION_UNITS` overrides the path's step per frame, to look at crawl that depends on the step's size
if (process.env.MOTION_UNITS !== undefined) {
  walk.unitsPerFrame = Number(process.env.MOTION_UNITS);
}

/**
 * The shortest signed turn from one angle to another.
 * @param {number} from Degrees.
 * @param {number} to Degrees.
 * @returns {number} Degrees, -180 to 180.
 */
function angleDelta(from, to) {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/**
 * Lays a path out in frames: every segment takes as many steps as its length at `unitsPerFrame` or its turn at
 * `degreesPerFrame` needs, whichever is more, so the step per frame is fixed and a pure turn works too. The first
 * point is held for `warmupFrames` frames that are not measured, so the history of the effects settles.
 * @param {{ unitsPerFrame: number, degreesPerFrame: number, warmupFrames: number, points: Array<{ origin: number[], angles: number[] }> }} definition The path file.
 * @returns {Array<{ origin: number[], angles: number[], record: boolean }>} One entry per frame to render.
 */
function buildFrames(definition) {
  const { points, unitsPerFrame, degreesPerFrame, warmupFrames } = definition;
  const frames = [];

  for (let index = 0; index < warmupFrames; index++) {
    frames.push({ origin: [...points[0].origin], angles: [...points[0].angles], record: false });
  }

  for (let segment = 0; segment < points.length - 1; segment++) {
    const from = points[segment];
    const to = points[segment + 1];
    const distance = Math.hypot(...from.origin.map((value, axis) => to.origin[axis] - value));
    const turn = Math.max(...from.angles.map((value, axis) => Math.abs(angleDelta(value, to.angles[axis]))));
    const steps = Math.max(1, Math.ceil(Math.max(distance / unitsPerFrame, turn / degreesPerFrame)));

    for (let step = 0; step < steps; step++) {
      const fraction = step / steps;

      frames.push({
        origin: from.origin.map((value, axis) => value + (to.origin[axis] - value) * fraction),
        angles: from.angles.map((value, axis) => value + angleDelta(value, to.angles[axis]) * fraction),
        record: true,
      });
    }
  }

  const last = points[points.length - 1];

  frames.push({ origin: [...last.origin], angles: [...last.angles], record: true });

  return frames;
}

/**
 * Installs what the replay needs inside the page: the camera and the view model driven from `__motion.override`, and
 * the readback of the frame that was drawn for it. Runs in the page, so it cannot use anything of this file.
 * @param {{ pinnedTime: number, scale: number }} options Where the client clock stands while it is pinned, and the
 * factor the frames are reduced by (a box filter), 1 for full size.
 */
function installMotion({ pinnedTime, scale }) {
  const { Camera, ScreenFrame, PostProcess, CL } = window.engine;
  const state = {
    camera: Camera,
    clientState: CL.state,
    override: null,
    weapon: null,
    pinClock: false,
    inPrepare: false,
    tag: -1,
    preparedTag: -1,
    wanted: -1,
    grabbing: false,
    resolve: null,
    pixels: null,
  };

  window.__motion = state;

  // Every frame is prepared (ScreenFrame.Prepare) and drawn (a requestAnimationFrame later, resolving the scene
  // in PostProcess.resolve), and only one frame is pending at a time. The tag a frame was prepared with is therefore the
  // step it shows, however many frames the browser took in between.
  const prepare = ScreenFrame.Prepare;

  ScreenFrame.Prepare = function () {
    state.preparedTag = state.tag;

    if (state.pinClock) {
      state.clientState.time = pinnedTime;
    }

    state.inPrepare = true;

    try {
      return prepare.call(ScreenFrame);
    } finally {
      state.inPrepare = false;
    }
  };

  // The override applies inside Prepare only: the probe baker moves the camera through the same call for its faces.
  const updateViewVectors = Camera.UpdateViewVectors;

  Camera.UpdateViewVectors = function () {
    const { override, weapon } = state;

    if (state.inPrepare && override !== null) {
      Camera.refdef.vieworg.setTo(...override.origin);
      Camera.refdef.viewangles.setTo(...override.angles);
    }

    const result = updateViewVectors.call(Camera);
    const viewent = state.clientState.viewent;

    // the weapon is calculated from the player's position, which a paused game does not do and a moved camera is not
    // at: it is carried rigidly with the camera, as it was when the walk started
    if (state.inPrepare && override !== null && weapon !== null && viewent !== null) {
      const { vieworg, viewangles } = Camera.refdef;

      for (let axis = 0; axis < 3; axis++) {
        viewent.origin[axis] = vieworg[axis]
          + Camera.vpn[axis] * weapon.forward + Camera.vright[axis] * weapon.right + Camera.vup[axis] * weapon.up;
        viewent.angles[axis] = viewangles[axis] + weapon.angles[axis];
      }
    }

    return result;
  };

  const canvas = document.getElementById('mainwindow');
  const scratch = document.createElement('canvas');
  const context = scratch.getContext('2d', { willReadFrequently: true });

  // The picture is read when the scene has been resolved to the screen, before the HUD, the pause plaque and the
  // console go over it (the clock in the HUD changes every second). The drawing buffer is only valid until the task
  // that drew it ends.
  const resolveScene = PostProcess.resolve;

  PostProcess.resolve = function (...args) {
    const result = resolveScene.apply(PostProcess, args);

    if (state.resolve !== null && state.preparedTag === state.wanted) {
      if (state.grabbing) {
        const { width, height } = canvas;

        scratch.width = width;
        scratch.height = height;
        context.drawImage(canvas, 0, 0);

        const full = context.getImageData(0, 0, width, height).data;
        const smallWidth = Math.floor(width / scale);
        const smallHeight = Math.floor(height / scale);
        const small = new Uint8ClampedArray(smallWidth * smallHeight * 4);

        // a box filter: every small pixel is the mean of the block of scale x scale pixels it stands for
        for (let y = 0; y < smallHeight; y++) {
          for (let x = 0; x < smallWidth; x++) {
            for (let channel = 0; channel < 4; channel++) {
              let sum = 0;

              for (let by = 0; by < scale; by++) {
                for (let bx = 0; bx < scale; bx++) {
                  sum += full[((y * scale + by) * width + x * scale + bx) * 4 + channel];
                }
              }

              small[(y * smallWidth + x) * 4 + channel] = sum / (scale * scale);
            }
          }
        }

        state.pixels = { width: smallWidth, height: smallHeight, data: small };
      }

      const { resolve } = state;

      state.resolve = null;
      resolve();
    }

    return result;
  };
}

/**
 * Puts the player at the start of the path, so the server sends what is there. Noclip keeps the player from falling
 * away. Runs in the page.
 * @param {{ origin: number[], angles: number[] }} view Where to look from.
 */
function placePlayer(view) {
  const edict = window.engine.SV.server.edicts[1];
  const { entity } = edict;

  entity.velocity.setTo(0, 0, 0);
  edict.setOrigin(entity.origin.copy().setTo(view.origin[0] - entity.view_ofs[0], view.origin[1] - entity.view_ofs[1], view.origin[2] - entity.view_ofs[2]));
}

/**
 * Remembers where the view model is relative to the camera, in the camera's own axes, for `installMotion` to keep it
 * there. Runs in the page, while the game is running, once the camera and the view model stand at the first view.
 * @param {{ origin: number[], angles: number[] }} view The first view, which the camera is put at first.
 * @returns {Promise<{ weapon: boolean }>} Whether the player has a view model to carry.
 */
async function captureWeapon(view) {
  const state = window.__motion;
  const { Camera } = window.engine;

  // one frame at the view, so the vectors and the weapon belong to the same pose
  state.override = { origin: view.origin, angles: view.angles };
  state.weapon = null;
  state.wanted = ++state.tag;
  state.grabbing = false;
  await new Promise((resolve) => {
    state.resolve = resolve;
  });

  const viewent = state.clientState.viewent;

  if (viewent === null || viewent.model === null) {
    return { weapon: false };
  }

  const delta = [0, 1, 2].map((axis) => viewent.origin[axis] - Camera.refdef.vieworg[axis]);
  const along = (vector) => delta[0] * vector[0] + delta[1] * vector[1] + delta[2] * vector[2];

  state.weapon = {
    forward: along(Camera.vpn),
    right: along(Camera.vright),
    up: along(Camera.vup),
    angles: [0, 1, 2].map((axis) => viewent.angles[axis] - Camera.refdef.viewangles[axis]),
  };

  return { weapon: true };
}

/**
 * Starts a replay: whether the client clock is held still while it runs. Runs in the page.
 * @param {{ pinClock: boolean }} job Whether to pin the clock.
 */
function beginReplay({ pinClock }) {
  window.__motion.pinClock = pinClock;
}

/**
 * Ends a replay: the camera and the clock are the game's again. Runs in the page.
 */
function endReplay() {
  const state = window.__motion;

  state.override = null;
  state.pinClock = false;
}

/**
 * Renders a batch of the frames of a path one by one and reads back the ones that count. Runs in the page.
 * @param {{ frames: Array<{ origin: number[], angles: number[], record: boolean }> }} job The frames.
 * @returns {Promise<{ width: number, height: number, frames: string[] }>} The frames that were recorded, RGBA at the
 * readback's size, base64.
 */
async function replayBatch({ frames }) {
  const state = window.__motion;
  const recorded = [];
  let size = { width: 0, height: 0 };

  for (const frame of frames) {
    state.override = { origin: frame.origin, angles: frame.angles };
    state.tag++;
    state.wanted = state.tag;
    state.grabbing = frame.record;
    state.pixels = null;

    await new Promise((resolve, reject) => {
      state.resolve = resolve;
      setTimeout(() => reject(new Error(`no frame was drawn for step ${state.tag}`)), 60000);
    });

    if (frame.record) {
      const { width, height, data } = state.pixels;
      let binary = '';

      for (let offset = 0; offset < data.length; offset += 8192) {
        binary += String.fromCharCode(...data.subarray(offset, offset + 8192));
      }

      size = { width, height };
      recorded.push(btoa(binary));
    }
  }

  return { ...size, frames: recorded };
}

/**
 * Replays a path in the page and hands the recorded frames over one at a time, in batches small enough for one message.
 * @param {import('playwright').Page} page The page.
 * @param {Array<{ origin: number[], angles: number[], record: boolean }>} frames The frames of the path.
 * @param {boolean} pinClock Whether to hold the client clock still.
 * @yields {{ width: number, height: number, rgba: Uint8Array }} Every recorded frame, in order.
 */
async function* replay(page, frames, pinClock) {
  const frameBytes = Math.ceil(VIEWPORT_WIDTH / SCALE) * Math.ceil(VIEWPORT_HEIGHT / SCALE) * 4;
  const batchSize = Math.max(1, Math.floor(BATCH_BYTES / frameBytes));

  await page.evaluate(beginReplay, { pinClock });

  try {
    for (let start = 0; start < frames.length; start += batchSize) {
      const batch = await page.evaluate(replayBatch, { frames: frames.slice(start, start + batchSize) });

      for (const encoded of batch.frames) {
        yield { width: batch.width, height: batch.height, rgba: new Uint8Array(Buffer.from(encoded, 'base64')) };
      }
    }
  } finally {
    await page.evaluate(endReplay);
  }
}

/**
 * Names a setting for a folder.
 * @param {string} text The setting's name and the mode.
 * @returns {string} Lower case, dashes for anything that is not a letter.
 */
function slugify(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Formats the grid of a run for the terminal.
 * @param {number[]} cells The metric per cell, row by row.
 * @returns {string} One line per row.
 */
function formatGrid(cells) {
  const lines = [];

  for (let row = 0; row < GRID.rows; row++) {
    lines.push(`    ${cells.slice(row * GRID.columns, (row + 1) * GRID.columns).map((value) => value.toFixed(2).padStart(6)).join(' ')}`);
  }

  return lines.join('\n');
}

fs.mkdirSync(outDir, { recursive: true });

const frames = buildFrames(walk);
const measured = frames.filter((frame) => frame.record);
const start = walk.points[0];

const server = await startServer(distDir, Number(portArgument));
const browser = await chromium.launch({
  args: USE_GPU
    ? ['--no-sandbox', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-webgl']
    : ['--no-sandbox', '--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT } });
const consoleLog = [];

page.on('console', (message) => {
  if (message.type() === 'error' || message.type() === 'warning' || message.type() === 'assert') {
    consoleLog.push(`[${message.type()}] ${message.text()}`);
  }
});
page.on('pageerror', (error) => consoleLog.push(`[pageerror] ${error.message}`));

const enter = createConsole(page);

await page.goto(`http://127.0.0.1:${portArgument}/?${GAME === 'id1' ? '' : `game=${GAME}&`}serverthread`, { waitUntil: 'load' });
await page.waitForFunction(() => window.engine?.CL?.cls !== undefined, null, { timeout: 60000 });
await page.waitForTimeout(3000);
await page.evaluate(installMotion, { pinnedTime: PINNED_CLIENT_TIME, scale: SCALE });

await enter(`map ${walk.map}`);
await page.waitForFunction(() => window.engine.CL.cls.signon === 4, null, { timeout: 90000, polling: 500 });
await page.waitForTimeout(5000);
await enter('sv_cheats 1');
await enter('god');
await enter('notarget');
await enter('noclip');

await page.evaluate(placePlayer, start);
await page.waitForTimeout(2000);

const { weapon } = await page.evaluate(captureWeapon, start);
const isPaused = () => page.evaluate(() => window.engine.CL.state.paused);

const renderer = await page.evaluate(() => {
  const gl = document.getElementById('mainwindow').getContext('webgl2');
  const debug = gl.getExtension('WEBGL_debug_renderer_info');

  return debug !== null ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : 'unknown';
});

console.log(`renderer: ${renderer}, ${measured.length} measured frames of ${walk.name} on ${walk.map}, view model: ${weapon}`);

if (USE_GPU === /swiftshader|llvmpipe/i.test(renderer)) {
  console.warn(USE_GPU ? 'MOTION_GPU=1 but the page runs on software GL' : 'software GL: fine for the shape of the numbers, not for a GPU\'s');
}

const runs = [];
let reference = null;

/**
 * One line of numbers for the terminal.
 * @param {object} run A run of `runs`.
 * @returns {string} Mean, lower half and the masked means.
 */
function formatNumbers(run) {
  const masked = Object.entries(run.masked).map(([name, value]) => `${name} mask ${value.mean.toFixed(3)} (${(value.coverage * 100).toFixed(1)}%)`);

  return [`mean ${run.mean.toFixed(3)}`, `lower half ${run.lowerHalf.toFixed(3)}`, ...masked].join(', ');
}

for (const mode of MODES) {
  const wantPaused = mode === 'paused';

  if ((await isPaused()) !== wantPaused) {
    await enter('pause');
  }

  // the brightness of every frame of every run of the mode, for the masks
  const packed = new Map();

  for (const setting of SETTINGS) {
    for (const command of setting.commands) {
      await enter(command);
    }

    await page.waitForTimeout(SETTLE_MS);

    const label = `${setting.name}, ${mode}`;
    const started = Date.now();
    const frameBrightness = [];
    let accumulator = null;
    let first = null;
    let size = null;

    for await (const { width, height, rgba } of replay(page, frames, wantPaused)) {
      accumulator ??= new FlickerAccumulator(width, height, GRID.columns, GRID.rows, WORST_FRAMES);
      size ??= { width, height };
      first ??= rgba;

      const brightness = luminance(rgba);

      frameBrightness.push(packBrightness(brightness));
      accumulator.push(brightness, rgba);
    }

    const result = accumulator.result();

    packed.set(setting.name, frameBrightness);
    reference ??= first;

    const folder = path.join(outDir, slugify(label));

    fs.mkdirSync(folder, { recursive: true });

    const writePicture = (name, rgba) => {
      const larger = enlarge(rgba, size.width, size.height, SCALE === 1 ? 1 : 2);

      fs.writeFileSync(path.join(folder, name), encodePng(larger.rgba, larger.width, larger.height));
    };

    writePicture('first.png', first);

    for (const [rank, entry] of result.worst.entries()) {
      writePicture(`worst-${rank + 1}-frame-${entry.frame}.png`, entry.rgba);
      writePicture(`worst-${rank + 1}-frame-${entry.frame}-difference.png`, entry.difference);
    }

    const hottest = result.cells.reduce((best, value, cell) => (value > result.cells[best] ? cell : best), 0);

    runs.push({
      setting: setting.name,
      mode,
      mean: result.mean,
      lowerHalf: result.lowerHalf,
      masked: {},
      hottestCell: { column: hottest % GRID.columns, row: Math.floor(hottest / GRID.columns), value: result.cells[hottest] },
      cells: result.cells,
      peak: result.peak,
      worstFrames: result.worst.map((entry) => ({ frame: entry.frame, score: entry.score, origin: measured[entry.frame].origin })),
      frameScores: result.frameScores,
      differenceToFirstRun: meanDifference(first, reference),
      seconds: (Date.now() - started) / 1000,
      size,
    });

    console.log(`\n${label}: mean ${result.mean.toFixed(3)}, lower half ${result.lowerHalf.toFixed(3)}, hottest cell (${runs.at(-1).hottestCell.column}, ${runs.at(-1).hottestCell.row}) ${result.cells[hottest].toFixed(3)}, worst frame ${result.worst[0].frame} (${result.worst[0].score.toFixed(3)})`);
    console.log(formatGrid(result.cells));
  }

  // every run of the mode measured in every mask
  for (const definition of MASKS) {
    const on = packed.get(definition.on);
    const off = packed.get(definition.off);

    if (on === undefined || off === undefined) {
      continue;
    }

    const maskAt = (time) => differenceMask(on[time], off[time], MASK_THRESHOLD);

    for (const run of runs.filter((entry) => entry.mode === mode)) {
      const masked = maskedFlicker(packed.get(run.setting), maskAt);
      const worst = masked.frameScores.reduce((best, value, index) => (value > masked.frameScores[best] ? index : best), 0);

      run.masked[definition.name] = {
        mean: masked.mean,
        coverage: masked.coverage,
        worstFrame: { frame: worst + 1, score: masked.frameScores[worst], origin: measured[worst + 1].origin },
        frameScores: masked.frameScores,
      };
    }

    // the mask of the first frame, to see what it covers
    const { width, height } = runs.find((entry) => entry.mode === mode).size;
    const picture = new Uint8Array(width * height * 4);

    for (const [pixel, value] of maskAt(0).entries()) {
      picture.set(value === 0 ? [0, 0, 0, 255] : [255, 255, 255, 255], pixel * 4);
    }

    const larger = enlarge(picture, width, height, SCALE === 1 ? 1 : 2);

    fs.writeFileSync(path.join(outDir, `${definition.name}-mask-${mode}-first.png`), encodePng(larger.rgba, larger.width, larger.height));
  }

  packed.clear();
}

// what one layer adds: the numbers of a run with SSR on minus the same run with SSR off, so the floor that detail
// sliding past gives to every run drops out
const layers = [];

for (const mode of MODES) {
  for (const probes of ['on', 'off']) {
    const withSsr = runs.find((run) => run.mode === mode && run.setting === `ssr on, probes ${probes}`);
    const withoutSsr = runs.find((run) => run.mode === mode && run.setting === `ssr off, probes ${probes}`);
    const cells = withSsr.cells.map((value, cell) => value - withoutSsr.cells[cell]);
    const masked = Object.fromEntries(Object.keys(withSsr.masked).map((name) => [name, withSsr.masked[name].mean - withoutSsr.masked[name].mean]));

    layers.push({
      layer: `ssr (probes ${probes})`,
      mode,
      mean: cells.reduce((total, value) => total + value, 0) / cells.length,
      lowerHalf: withSsr.lowerHalf - withoutSsr.lowerHalf,
      masked,
      cells,
    });
    console.log(`\nssr minus no ssr, probes ${probes}, ${mode}: mean ${layers.at(-1).mean.toFixed(3)}, lower half ${layers.at(-1).lowerHalf.toFixed(3)}, ${Object.entries(masked).map(([name, value]) => `${name} mask ${value.toFixed(3)}`).join(', ')}`);
    console.log(formatGrid(cells));
  }
}

console.log('\nsummary:');

for (const run of runs) {
  console.log(`  ${`${run.setting}, ${run.mode}`.padEnd(30)} ${formatNumbers(run)}`);
}

const samples = await page.evaluate(() => window.engine.PostProcess.msaaSamples);

fs.writeFileSync(path.join(outDir, 'motion.json'), JSON.stringify({
  path: walk.name,
  map: walk.map,
  game: GAME,
  renderer,
  viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
  msaaSamples: samples,
  readback: { scale: SCALE, grid: GRID },
  unitsPerFrame: walk.unitsPerFrame,
  masks: { definitions: MASKS, threshold: MASK_THRESHOLD },
  measuredFrames: measured.length,
  viewModel: weapon,
  runs,
  layers,
  log: consoleLog.slice(0, 40),
}, null, 2));

console.log(`\n${runs.length} runs written to ${outDir}; metric: mean |f(t+1) - 2 f(t) + f(t-1)| of brightness (0 to 255) per cell, over ${measured.length - 2} frame triples`);

if (consoleLog.length > 0) {
  console.warn(`browser console: ${consoleLog.slice(0, 5).join('; ')}`);
}

await browser.close();
server.close();
