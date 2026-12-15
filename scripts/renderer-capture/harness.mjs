/**
 * What the scripts of this folder share: serving a build next to a running dedicated server and typing console
 * commands into the page. See docs/browser-verification.md, section 8.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';

const DEDICATED = { host: '127.0.0.1', port: Number(process.env.DEDICATED_PORT ?? 3000) };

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
