#!/usr/bin/env node
/**
 * Measures the GPU time of the scene on the real GPU, at fixed views and under named settings, and counts the
 * full-screen copies each frame makes and the screen-space reflection passes it runs. The mirrored views of planar
 * reflections are drawn before the scene's timer starts and are timed apart. Run it on a build before and after a
 * change. See docs/browser-verification.md, section 9.
 *
 * Usage:   node scripts/renderer-capture/gpu-bench.mjs <distDir> <benchFile> <outDir> [port]
 *
 * - `<distDir>` is a production browser build, `<benchFile>` a JSON file with the map, the settings to compare and the
 *   views (`views/hw_doom-glass.json` is an example), `<outDir>` receives `results.json` and one PNG per view.
 * - It is served on `[port]` (default 3121) with `/qfs/*` proxied to a running dedicated server, which is left alone.
 *   `DEDICATED_PORT` overrides its port (default 3000), `CAPTURE_GAME` names the mod, `id1` when left out.
 * - `BENCH_MSAA` is a comma-separated list of `gl_msaa` values (default `4`), `BENCH_ROUNDS` how often every setting is
 *   measured at a view (default 2): the spread between rounds is the noise a difference has to beat.
 * - `BENCH_VIEWPORT=<width>x<height>` is the size of the page (default `1920x1080`), `BENCH_FRAMES` how many frames a
 *   sample is the median of (default 120): fewer keep a run at a high resolution short.
 * - `BENCH_PROFILE=1` also reads the time of every section of the frame (`r_profile`) for each setting, after the rounds
 *   of a view, into `results.json`: which pass a difference comes from. Not reliable where frames take very long (4K).
 *
 * The page runs its server in-thread (`?serverthread`) because the player has to stand at the view: the server sends
 * the entities around the player, so a camera moved on the client alone sees the map without its brush entities.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { chromium } from 'playwright';

import { chromiumArguments, createConsole, loadMapInNoclip, openClient, parseArguments, placePlayer, startServer } from './harness.mjs';

const { values: [distDir, benchFile, outDir], port } = parseArguments('gpu-bench.mjs', ['<distDir>', '<benchFile>', '<outDir>'], 3121);

const VIEWPORT = parseViewport(process.env.BENCH_VIEWPORT ?? '1920x1080');
const BOOT_VIEWPORT = { width: 960, height: 540 };
const MSAA_VALUES = (process.env.BENCH_MSAA ?? '4').split(',');
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 2);
const PROFILE = process.env.BENCH_PROFILE === '1';

// frames that are left out after a change of setting or view, and frames a sample is the median of
const SETTLE_FRAMES = 12;
const PROFILE_LATENCY_FRAMES = 40;
const SAMPLE_FRAMES = Number(process.env.BENCH_FRAMES ?? 120);

const bench = JSON.parse(fs.readFileSync(benchFile, 'utf8'));

/**
 * Reads a page size.
 * @param {string} text `<width>x<height>`.
 * @returns {{ width: number, height: number }} The size.
 */
function parseViewport(text) {
  const match = /^(\d+)x(\d+)$/.exec(text);

  if (match === null) {
    throw new Error(`BENCH_VIEWPORT is "${text}", not <width>x<height>`);
  }

  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * Hooks the frame inside the page: a timer query from `PostProcess.begin` to `end`, the copies and screen-space
 * reflection passes in between, a second one from the first mirrored view of planar reflections to `PostProcess.begin`
 * (they are drawn before it, and two timer queries cannot overlap), and the camera. Runs in the page, so it cannot use
 * anything of this file.
 */
function installBench() {
  const { Camera, Frame, PostProcess } = window.engine;
  const gl = document.getElementById('mainwindow').getContext('webgl2');
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const state = {
    renderer: debug !== null ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : 'unknown',
    timer: timer !== null,
    camera: null,
    // whether the scene is timed here; off while `r_speeds` runs timer queries of its own
    timing: true,
    frames: [],
    // counts the samples: a timer query answers dozens of frames late, so a frame says which sample it was drawn for
    sampleId: 0,
    current: { colorCopies: 0, depthCopies: 0, screenReflections: 0 },
  };

  window.__bench = state;

  if (timer === null) {
    return;
  }

  const hookOwner = Camera;
  const updateView = hookOwner.UpdateView;

  // FirstPersonView.CalcRefdef runs before the view vectors are derived, so setting the view here wins over it
  hookOwner.UpdateView = function () {
    if (state.camera !== null) {
      Camera.refdef.vieworg.setTo(...state.camera.origin);
      Camera.refdef.viewangles.setTo(...state.camera.angles);
    }

    return updateView.call(hookOwner);
  };

  const begin = PostProcess.begin;
  const end = PostProcess.end;
  const copySceneColor = PostProcess.copySceneColor;
  const copySceneDepth = PostProcess.copySceneDepth;
  const pending = [];
  let active = null;
  let planarActive = null;
  let planarOfFrame = null;
  let sceneStarted = false;

  // the scene is timed from its first pass: the small view screen-space reflections are traced in, which is drawn before
  // the scene's target is bound, or else that target (and always there in a build that traces them after the opaque pass)
  const startScene = () => {
    if (sceneStarted) {
      return;
    }

    sceneStarted = true;
    state.current = { colorCopies: 0, depthCopies: 0, screenReflections: 0 };
    state.frameStart = performance.now();
    planarOfFrame = planarActive;

    if (planarActive !== null) {
      gl.endQuery(timer.TIME_ELAPSED_EXT);
      planarActive = null;
    }

    if (state.timing && active === null) {
      active = gl.createQuery();
      gl.beginQuery(timer.TIME_ELAPSED_EXT, active);
    }
  };

  PostProcess.copySceneColor = function (...args) {
    state.current.colorCopies++;

    return copySceneColor.apply(PostProcess, args);
  };

  PostProcess.copySceneDepth = function (...args) {
    state.current.depthCopies++;

    return copySceneDepth.apply(PostProcess, args);
  };

  // the screen-space reflections of opaque surfaces read the frame without a copy: their march is counted instead
  const beginPass = Frame.beginPass;

  Frame.beginPass = function (name, ...args) {
    if (name === 'ssr-view') {
      startScene();
    }

    if (name === 'ssr-march') {
      state.current.screenReflections++;
    }

    if (state.timing && name === 'planar-reflection' && planarActive === null && active === null) {
      planarActive = gl.createQuery();
      gl.beginQuery(timer.TIME_ELAPSED_EXT, planarActive);
    }

    return beginPass.call(Frame, name, ...args);
  };

  PostProcess.begin = function () {
    startScene();

    return begin.call(PostProcess);
  };

  PostProcess.end = function () {
    const result = end.call(PostProcess);

    sceneStarted = false;

    if (active !== null) {
      gl.endQuery(timer.TIME_ELAPSED_EXT);
      pending.push({ query: active, planar: planarOfFrame, frame: { ...state.current, sampleId: state.sampleId, cpu: performance.now() - state.frameStart } });
      active = null;
      planarOfFrame = null;
    }

    // results arrive some frames later, the mirrored views' before the scene's; a query that overlapped a disjoint
    // event is not worth anything
    while (pending.length > 0 && gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE)) {
      const { query, planar, frame } = pending.shift();
      const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);

      if (!disjoint) {
        const planarGpu = planar !== null ? gl.getQueryParameter(planar, gl.QUERY_RESULT) / 1e6 : 0;

        state.frames.push({ ...frame, gpu: gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6, planar: planarGpu });
      }

      gl.deleteQuery(query);

      if (planar !== null) {
        gl.deleteQuery(planar);
      }
    }

    return result;
  };
}

/**
 * Pins the camera to a view (`installBench` applies it every frame). Runs in the page.
 * @param {{ origin: number[], angles: number[] }} view Where to look from.
 */
function pinCamera(view) {
  window.__bench.camera = view;
}

/**
 * Waits until the page has drawn some frames. Runs in the page.
 * @param {number} count How many.
 */
async function waitFrames(count) {
  for (let i = 0; i < count; i++) {
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
    });
  }
}

/**
 * Sets console variables in the page, each one read back. Typing them (`createConsole`) takes seconds per variable,
 * several times what a sample takes. Runs in the page; `gl_msaa` is a variable at hand, for its class.
 * @param {string[]} commands Lines of `<cvar> <value>`.
 */
function setCvars(commands) {
  const Cvar = window.engine.PostProcess.msaa.constructor;

  for (const command of commands) {
    const [name, value] = command.trim().split(/\s+/);

    if (Cvar.FindVar(name) === null) {
      throw new Error(`${name} is no console variable`);
    }

    Cvar.Set(name, value);

    if (Cvar.FindVar(name).string !== value) {
      throw new Error(`${name} is "${Cvar.FindVar(name).string}" after setting it to "${value}"`);
    }
  }
}

/**
 * Reads the table of `r_profile`: the bench's own queries stop, `r_speeds 2` measures a few of its windows, and then the
 * bench times the scene again.
 * @returns {Promise<string[]>} The lines of the table.
 */
async function readProfile() {
  await page.evaluate(() => {
    window.__bench.timing = false;
  });
  await page.waitForTimeout(500);
  await page.evaluate(setCvars, ['r_speeds 2']);
  // the queries of the first frames answer late: the table is read once whole windows of half a second hold answers
  await page.evaluate(waitFrames, PROFILE_LATENCY_FRAMES);
  await page.waitForTimeout(1200);

  const lines = await enter('r_profile');

  await page.evaluate(setCvars, ['r_speeds 0']);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    window.__bench.timing = true;
  });

  return lines;
}

/**
 * Measures the frames that follow. Runs in the page.
 * @param {{ settle: number, frames: number }} counts How many frames to leave out and how many to take.
 * @returns {Promise<{ gpu: number, planar: number, cpu: number, colorCopies: number, depthCopies: number, screenReflections: number }>}
 * The median of each.
 */
async function sample({ settle, frames }) {
  const state = window.__bench;
  const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
  const waitUntil = (done) => new Promise((resolve) => {
    const step = () => {
      if (done()) {
        resolve();
      } else {
        requestAnimationFrame(step);
      }
    };

    step();
  });
  let left = settle;

  await waitUntil(() => left-- <= 0);
  state.sampleId++;
  state.frames.length = 0;
  const ofSample = () => state.frames.filter((frame) => frame.sampleId === state.sampleId);

  await waitUntil(() => ofSample().length >= frames);

  const taken = ofSample();

  return {
    gpu: median(taken.map((frame) => frame.gpu)),
    planar: median(taken.map((frame) => frame.planar)),
    cpu: median(taken.map((frame) => frame.cpu)),
    colorCopies: median(taken.map((frame) => frame.colorCopies)),
    depthCopies: median(taken.map((frame) => frame.depthCopies)),
    screenReflections: median(taken.map((frame) => frame.screenReflections)),
  };
}

/**
 * Formats a list of timings as a range when the rounds differ.
 * @param {number[]} values Milliseconds per round.
 * @returns {string} The range with two decimals.
 */
function formatRange(values) {
  const low = Math.min(...values).toFixed(2);
  const high = Math.max(...values).toFixed(2);

  return low === high ? low : `${low}–${high}`;
}

fs.mkdirSync(outDir, { recursive: true });

const server = await startServer(distDir, port);
const browser = await chromium.launch({ args: chromiumArguments(true) });
// booting and typing commands wait for frames, so that part runs at a small size
const page = await browser.newPage({ viewport: BOOT_VIEWPORT });
const { enter } = createConsole(page);
const pageErrors = [];

page.on('pageerror', (error) => pageErrors.push(error.message));

await openClient(page, port, { serverThread: true });
await page.evaluate(installBench);

const { renderer, timer } = await page.evaluate(() => ({ renderer: window.__bench.renderer, timer: window.__bench.timer }));

console.log(`renderer: ${renderer}`);

if (!timer) {
  throw new Error('EXT_disjoint_timer_query_webgl2 is not available, nothing can be measured');
}

if (/swiftshader|llvmpipe/i.test(renderer)) {
  console.warn('software GL: these numbers say nothing about a GPU');
}

await loadMapInNoclip(page, enter, bench.map);
await page.setViewportSize(VIEWPORT);

const results = [];

/**
 * Writes what was measured so far, after every view: a run that is stopped keeps the views it finished.
 */
async function saveResults() {
  const scene = await page.evaluate(() => {
    const { width, height, msaaSamples } = window.engine.PostProcess;

    return { width, height, msaaSamples };
  });

  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ renderer, map: bench.map, viewport: VIEWPORT, scene, rounds: ROUNDS, results, pageErrors: pageErrors.slice(0, 20) }, null, 2));
}

// gl_msaa_highres would lower the samples of a large page; a build from before 2026-12-27 does not have it
const limitsSamples = await page.evaluate(() => Boolean(window.engine.PostProcess.msaaHighResolution));
const unlimitedSamples = limitsSamples ? ['gl_msaa_highres 0'] : [];

for (const msaa of MSAA_VALUES) {
  await page.evaluate(setCvars, [`gl_msaa ${msaa}`, ...unlimitedSamples]);
  await page.waitForTimeout(1000);

  for (const view of bench.views) {
    await page.evaluate(placePlayer, view);
    await page.evaluate(pinCamera, view);
    await page.waitForTimeout(1500);

    // a running game changes the scene under the measurement: waves start, monsters walk in, tints come and go
    await enter('pause');
    await page.waitForTimeout(500);

    const row = { msaa, view: view.name, settings: {} };

    for (const setting of bench.settings) {
      row.settings[setting.name] = { gpu: [], planar: [], cpu: [], colorCopies: 0, depthCopies: 0, screenReflections: 0 };
    }

    for (let round = 0; round < ROUNDS; round++) {
      for (const setting of bench.settings) {
        await page.evaluate(setCvars, setting.commands);

        const measured = await page.evaluate(sample, { settle: SETTLE_FRAMES, frames: SAMPLE_FRAMES });
        const entry = row.settings[setting.name];

        entry.gpu.push(measured.gpu);
        entry.planar.push(measured.planar);
        entry.cpu.push(measured.cpu);
        entry.colorCopies = measured.colorCopies;
        entry.depthCopies = measured.depthCopies;
        entry.screenReflections = measured.screenReflections;
      }
    }

    if (PROFILE) {
      for (const setting of bench.settings) {
        await page.evaluate(setCvars, setting.commands);
        row.settings[setting.name].profile = await readProfile();
      }
    }

    await page.screenshot({ path: path.join(outDir, `msaa${msaa}-${view.name}.png`) });
    await enter('pause');

    // a view that looks right can still lack what it is meant to measure, and then every number in its row is wrong
    if (Object.values(row.settings).every((entry) => entry.colorCopies === 0 && entry.screenReflections === 0)) {
      console.warn(`${view.name}: no setting made a color copy or reflected the screen, is what should be measured in the view?`);
    }

    results.push(row);
    await saveResults();
  }
}

const names = bench.settings.map((setting) => setting.name);

console.log(`\n| gl_msaa | View | ${names.join(' | ')} |`);
console.log(`|---|---|${names.map(() => '---:').join('|')}|`);

for (const row of results) {
  const cells = names.map((name) => {
    const entry = row.settings[name];

    const planar = entry.planar.some((value) => value > 0) ? ` + ${formatRange(entry.planar)} mirrored` : '';

    return `${formatRange(entry.gpu)}${planar} (${entry.colorCopies}c ${entry.depthCopies}d ${entry.screenReflections}s)`;
  });

  console.log(`| ${row.msaa} | ${row.view} | ${cells.join(' | ')} |`);
}

console.log('\nScene GPU ms, range over the rounds; + the mirrored views of planar reflections, drawn before the scene, where a');
console.log('frame had any; (color copies, depth copies, screen-space reflection passes) per frame.');

if (pageErrors.length > 0) {
  console.warn(`page errors: ${pageErrors.slice(0, 5).join('; ')}`);
}

await browser.close();
server.close();
