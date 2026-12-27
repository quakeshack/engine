/**
 * What the scripts of this folder share: reading the command line, the Chromium switches for WebGL, serving a build
 * next to a running dedicated server, booting the page, typing console commands into it and putting the player at a
 * view. Importing it starts nothing. See docs/browser-verification.md, section 8.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';

const DEDICATED = { host: '127.0.0.1', port: Number(process.env.DEDICATED_PORT ?? 3000) };

/** The mod the build and the dedicated server run (`CAPTURE_GAME`), `id1` when left out. */
export const GAME = process.env.CAPTURE_GAME ?? 'id1';

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpeg': 'image/jpeg',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
};

/**
 * Reads the command line of a script of this folder: its required arguments, then an optional port to serve the build
 * on. Prints the usage and exits with 2 when a required argument is missing.
 * @param {string} script The script's file name, for the usage line.
 * @param {string[]} names The required arguments as the usage line names them (`<distDir>`).
 * @param {number} defaultPort The port when none is given.
 * @returns {{ values: string[], port: number }} The required arguments in order, and the port.
 */
export function parseArguments(script, names, defaultPort) {
  const given = process.argv.slice(2);

  if (given.length < names.length) {
    console.error(`usage: node scripts/renderer-capture/${script} ${names.join(' ')} [port]`);
    process.exit(2);
  }

  return { values: given.slice(0, names.length), port: Number(given[names.length] ?? defaultPort) };
}

/**
 * The Chromium switches that give a headless page WebGL: software GL (SwiftShader), or the real GPU through ANGLE on
 * Vulkan, which runs it flat out (one run at a time).
 * @param {boolean} useGpu Whether to render on the real GPU.
 * @returns {string[]} The `args` of `chromium.launch`.
 */
export function chromiumArguments(useGpu) {
  return useGpu
    ? ['--no-sandbox', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-webgl']
    : ['--no-sandbox', '--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'];
}

/**
 * Serves a build and forwards game files to the dedicated server.
 * @param {string} distDir Folder of the production browser build.
 * @param {number} port Port to listen on.
 * @returns {Promise<http.Server>} The listening server.
 */
export async function startServer(distDir, port) {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');

    if (url.pathname.startsWith('/qfs/')) {
      const forwarded = http.request({ ...DEDICATED, path: request.url, method: request.method, headers: request.headers }, (upstream) => {
        response.writeHead(upstream.statusCode, upstream.headers);
        upstream.pipe(response);
      });

      forwarded.on('error', () => {
        response.writeHead(502);
        response.end();
      });
      request.pipe(forwarded);

      return;
    }

    let file = path.join(distDir, decodeURIComponent(url.pathname));

    if (file.endsWith('/')) {
      file += 'index.html';
    }

    fs.readFile(file, (error, data) => {
      if (error) {
        response.writeHead(404);
        response.end();

        return;
      }

      response.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(file)] ?? 'application/octet-stream' });
      response.end(data);
    });
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));

  return server;
}

/**
 * Makes the functions that type console commands into a page and set console variables, each one checked.
 * @param {import('playwright').Page} page The page of the client.
 * @returns {{ enter: (command: string) => Promise<string[]>, readCvar: (name: string) => Promise<string>, setCvar: (name: string, value: string | number) => Promise<void>, applySetting: (commands: string[]) => Promise<void> }}
 * The functions, described where they are defined.
 */
export function createConsole(page) {
  const isOpen = () => page.evaluate(() => window.engine.ConsoleOverlay.isOpen);

  // the last finished line before a command: what follows it is what the command printed, so an echo of the same
  // command entered earlier cannot pass for this one
  const mark = () => page.evaluate(() => {
    const { Con } = window.engine;

    window.__consoleMark = Con.current > 0 ? Con.text[Con.current - 1] : null;
  });
  const printedSinceMark = () => page.evaluate(() => {
    const { text } = window.engine.Con;

    return text.slice(text.indexOf(window.__consoleMark) + 1)
      .filter((line) => line && line.text)
      .map((line) => line.text);
  });

  // the lines a command printed after its echo, `null` while its echo is not among them
  const printedAfterEcho = (lines, command) => {
    const echo = lines.findIndex((line) => line.startsWith(']') && line.slice(1).trim().toLowerCase() === command.toLowerCase());

    return echo >= 0 ? lines.slice(echo + 1) : null;
  };

  /**
   * Types a console line and makes sure the whole line arrived: the first character typed right after the drawer
   * opens can be swallowed, which turns it into a different command, so a retry leads with a space.
   * @param {string} command The line to type.
   * @returns {Promise<string[]>} The lines the command printed.
   */
  async function enter(command) {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (!(await isOpen())) {
        await page.keyboard.press('Backquote');
        await page.waitForTimeout(900);
      }

      await mark();

      // a retry leads with a space, so a swallowed first keystroke costs nothing (the tokenizer skips leading blanks)
      await page.keyboard.type(attempt === 0 ? command : ` ${command}`, { delay: 15 });
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);

      const printed = printedAfterEcho(await printedSinceMark(), command);

      if (await isOpen()) {
        await page.keyboard.press('Backquote');
        await page.waitForTimeout(300);
      }

      if (printed !== null) {
        return printed;
      }
    }

    const lastLines = await page.evaluate(() => window.engine.Con.text.slice(-8).map((line) => line?.text ?? ''));

    throw new Error(`could not enter: ${command}; the console ends with:\n${lastLines.join('\n')}`);
  }

  /**
   * Prints a variable on the console and reads its value off the printout.
   * @param {string} name The variable.
   * @returns {Promise<string>} Its value.
   */
  async function readCvar(name) {
    const pattern = new RegExp(`^"${name}" is "([^"]*)"`);
    let printed = await enter(name);

    // the echo is printed at once, the command runs with the next frame, which takes a while on software GL; the mark
    // of the attempt that arrived stays, so the printout is looked for after that echo only
    for (let waited = 0; waited <= 5000; waited += 250) {
      for (const line of printed) {
        const match = pattern.exec(line);

        if (match !== null) {
          return match[1];
        }
      }

      await page.waitForTimeout(250);
      printed = printedAfterEcho(await printedSinceMark(), name) ?? [];
    }

    throw new Error(`could not read ${name}: it printed ${JSON.stringify(printed)}`);
  }

  /**
   * Sets a variable and fails unless reading it back gives the value (a cheat refused, a typo in the name).
   * @param {string} name The variable.
   * @param {string | number} value Its new value.
   */
  async function setCvar(name, value) {
    const wanted = String(value);

    await enter(`${name} ${/\s/.test(wanted) ? `"${wanted}"` : wanted}`);

    const actual = await readCvar(name);
    const numeric = wanted.trim() !== '' && !Number.isNaN(Number(wanted)) && !Number.isNaN(Number(actual));

    if (numeric ? Number(actual) !== Number(wanted) : actual !== wanted) {
      throw new Error(`${name} is "${actual}" after setting it to "${wanted}"`);
    }
  }

  /**
   * Applies a setting of a path, views or bench file, each line read back.
   * @param {string[]} commands Lines of `<cvar> <value>`.
   */
  async function applySetting(commands) {
    for (const command of commands) {
      const [name, ...value] = command.trim().split(/\s+/);

      await setCvar(name, value.join(' ').replace(/^"(.*)"$/, '$1'));
    }
  }

  return { enter, readCvar, setCvar, applySetting };
}

/**
 * Collects the page's console errors, warnings and failed asserts (how the frame's checks, `Frame`, report in a
 * development build) and its uncaught exceptions.
 * @param {import('playwright').Page} page The page of the client.
 * @returns {string[]} The lines so far, `[<type>] <text>`, filled as the page runs.
 */
export function collectConsoleLog(page) {
  const lines = [];

  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning' || message.type() === 'assert') {
      lines.push(`[${message.type()}] ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => lines.push(`[pageerror] ${error.message}`));

  return lines;
}

/**
 * Opens the client of the game `GAME` names and waits until it is up, then 3 seconds more. Fails when the build has no
 * `Camera.UpdateView`, which every script hooks to place the camera: a hook on a name the engine no longer calls does
 * nothing, and every view is then taken in the direction the player spawned in.
 * @param {import('playwright').Page} page The page.
 * @param {number} port Where `startServer` serves the build.
 * @param {{ serverThread: boolean }} options Whether the page runs its server in-thread (`?serverthread`), which
 * gives the page `window.engine.SV` and lets a script move the player's edict; without it the server runs in a worker
 * and the page waits for the client's server controller.
 */
export async function openClient(page, port, { serverThread }) {
  const query = [GAME === 'id1' ? null : `game=${GAME}`, serverThread ? 'serverthread' : null].filter((part) => part !== null);
  const isReady = serverThread
    ? () => window.engine?.CL?.cls !== undefined
    : () => window.engine?.CL?.cls?.serverController;

  await page.goto(`http://127.0.0.1:${port}/${query.length > 0 ? `?${query.join('&')}` : ''}`, { waitUntil: 'load' });
  await page.waitForFunction(isReady, null, { timeout: 60000 });

  if (!(await page.evaluate(() => window.engine.Camera?.UpdateView instanceof Function))) {
    throw new Error('the build has no Camera.UpdateView, the scripts of this folder cannot place the camera');
  }

  await page.waitForTimeout(3000);
}

/**
 * Loads a map with the `map` command, waits for the signon and 5 seconds more, and turns on `sv_cheats`, `god`,
 * `notarget` and `noclip`, so the player can be put anywhere (`placePlayer`) and nothing attacks it.
 * @param {import('playwright').Page} page The page.
 * @param {(command: string) => Promise<string[]>} enter The `enter` of `createConsole`.
 * @param {string} map The map's name.
 */
export async function loadMapInNoclip(page, enter, map) {
  await enter(`map ${map}`);
  await page.waitForFunction(() => window.engine.CL.cls.signon === 4, null, { timeout: 90000, polling: 500 });
  await page.waitForTimeout(5000);
  await enter('sv_cheats 1');
  await enter('god');
  await enter('notarget');
  await enter('noclip');
}

/**
 * Puts the player at a view, so the server sends the entities around it: a camera moved on the client alone sees the
 * map without its brush entities. The view is the eye's position, the edict is put the player's `view_ofs` below it.
 * Noclip keeps the player from falling away. Runs in the page, which has to run its server in-thread
 * (`openClient` with `serverThread`).
 * @param {{ origin: number[], angles: number[] }} view Where to look from.
 */
export function placePlayer(view) {
  const edict = window.engine.SV.server.edicts[1];
  const { entity } = edict;

  entity.velocity.setTo(0, 0, 0);
  edict.setOrigin(entity.origin.copy().setTo(view.origin[0] - entity.view_ofs[0], view.origin[1] - entity.view_ofs[1], view.origin[2] - entity.view_ofs[2]));
}
