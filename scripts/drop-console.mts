/**
 * Preload that drops every `console.*` call from the engine's and the games' code as it is loaded, as the production
 * builds do (`@rollup/plugin-strip` in the Vite configurations). Tools that time the source run with it, so they do not
 * time assertions and debug output no player gets:
 *
 *   node --import tsx --import ./scripts/drop-console.mts scripts/measure-horde.mts ...
 *
 * It goes after `tsx`, whose output it transforms. Worker threads inherit it.
 */

import { registerHooks } from 'node:module';

import { transformSync } from 'esbuild';

const SOURCE = new URL('../source/', import.meta.url).href;

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);

    if (!url.startsWith(SOURCE) || loaded.format !== 'module' || !loaded.source) {
      return loaded;
    }

    const code = typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source);

    return { ...loaded, source: transformSync(code, { loader: 'js', format: 'esm', target: 'node24', drop: ['console'] }).code };
  },
});
