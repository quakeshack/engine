/**
 * Writes a game's `entities.def`, the entity list for map editors, from the `QUAKED` comments in its code.
 *
 *   node --import tsx scripts/sync-entities-def.mts <mod> [--check]
 *
 * It takes what the game registers, so an entity of id1 that the mod replaces has the comment of the mod if there is one, and id1's
 * otherwise. The result goes to `data/<mod>/entities.def`. With `--check` nothing is written, and it fails when the file is out of date.
 *
 * A comment that cannot be right is an error, and nothing is written then: a header an editor cannot read, a classname
 * other than that of the class below it, a box other than the class's `_size`, an entity the game does not register.
 * What has no comment is listed for a human to decide: most of it only exists at runtime, such as projectiles.
 *
 * How to use it: the skill `entities-def-sync`.
 */

import { existsSync, globSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import type { EntityClass } from '../source/game/id1/entity/BaseEntity.ts';

const PROJECT_ROOT = join(import.meta.dirname, '..');

/** The game every mod builds on. */
const BASE_GAME = 'id1';

/** Bits 8 to 11 are the skill and deathmatch flags, which every editor knows by itself. */
const MAX_FLAGS = 8;

/** Brush entities that only the map compiler sees. */
const COMPILER_ENTITIES = /^func_(group|detail(_\w+)?)$/;

const NUMBER = String.raw`-?(?:\d+\.?\d*|\.\d+)`;
const TRIPLE = String.raw`\(${NUMBER} ${NUMBER} ${NUMBER}\)`;
const HEADER = new RegExp(String.raw`^QUAKED (?<classname>\w+) ${TRIPLE} (?:\?|(?<mins>${TRIPLE}) (?<maxs>${TRIPLE}))(?<flags>(?: \w+)*)$`);

/** A comment with the class it stands in front of. */
interface Definition {
  readonly classname: string;
  readonly mins: string | null;
  readonly maxs: string | null;
  /** The header and the description, without the frame of the comment. */
  readonly lines: readonly string[];
  /** File and line, for messages. */
  readonly place: string;
}

const errors: string[] = [];

/**
 * @param triple Three numbers in parentheses.
 * @returns The numbers.
 */
function parseTriple(triple: string): number[] {
  return triple.slice(1, -1).split(' ').map(Number);
}

/**
 * Reads every `QUAKED` comment of a game.
 * @param game The directory of the game below `source/game`.
 * @returns The definitions by classname. What is wrong with a comment is added to `errors`.
 */
function readDefinitions(game: string): Map<string, Definition> {
  const definitions = new Map<string, Definition>();
  const directory = join(PROJECT_ROOT, 'source/game', game);

  for (const file of globSync('**/*.ts', { cwd: directory, exclude: (path) => path === 'test' }).sort()) {
    const source = readFileSync(join(directory, file), 'utf8');
    let found = 0;

    for (const match of source.matchAll(/\/\*\*\n((?: \*(?:[^\n/][^\n]*)?\n)*) \*\//g)) {
      const lines = match[1].split('\n').slice(0, -1).map((line) => line.replace(/^ \* ?/, '').trimEnd());

      if (!lines.some((line) => line.startsWith('QUAKED'))) {
        continue;
      }

      found++;

      const place = `${relative(PROJECT_ROOT, join(directory, file))}:${source.slice(0, match.index).split('\n').length + 1}`;
      const header = HEADER.exec(lines[0])?.groups;

      if (header === undefined) {
        errors.push(`${place}: an editor cannot read "${lines[0]}". It has to be the first line: QUAKED name (r g b) (mins) (maxs) FLAGS, or ? instead of the box for brushes`);
        continue;
      }

      const { mins = null, maxs = null, flags } = header;
      const classname = header.classname;
      const classBelow = /^\n(?:@\w+\n)*export [^\n]*\bclass [\s\S]*?\n\}\n/.exec(source.slice(match.index + match[0].length))?.[0] ?? '';
      const classnameBelow = /static (?:override )?(?:readonly )?classname(?:: string)? = '(\w+)'/.exec(classBelow)?.[1];

      // a class without a classname replaces one of the base game and inherits it: `extends` is all there is to see here
      if (classBelow === '' || (classnameBelow ?? classname) !== classname || (classnameBelow === undefined && !classBelow.includes(' extends '))) {
        errors.push(`${place}: describes ${classname}, but the class below it is ${classnameBelow ?? 'none'}`);
      }

      if (flags.trim().split(' ').length > MAX_FLAGS) {
        errors.push(`${place}: ${classname} has more than ${MAX_FLAGS} spawnflags`);
      }

      if (definitions.has(classname)) {
        errors.push(`${place}: ${classname} is described at ${definitions.get(classname)!.place} already`);
      }

      definitions.set(classname, { classname, mins, maxs, lines, place });
    }

    if (found !== [...source.matchAll(/\bQUAKED \w/g)].length) {
      errors.push(`source/game/${game}/${file}: has a QUAKED comment that is no JSDoc comment of the usual shape`);
    }
  }

  return definitions;
}

/**
 * Compares the box of a definition with the one the class gives its entities, as far as it is declared (monsters).
 * @param definition The definition.
 * @param entityClass The class the game has registered.
 */
function checkBox(definition: Definition, entityClass: EntityClass): void {
  const { _size: size } = entityClass as EntityClass & { readonly _size?: readonly [Iterable<number> | null, Iterable<number> | null] };

  if (!size?.[0] || !size[1] || definition.mins === null || definition.maxs === null) {
    return;
  }

  const actual = [...size[0], ...size[1]];
  const described = [...parseTriple(definition.mins), ...parseTriple(definition.maxs)];

  if (actual.some((value, index) => value !== described[index])) {
    errors.push(`${definition.place}: ${definition.classname} is ${actual.join(' ')}, not ${described.join(' ')}`);
  }
}

/**
 * @param mod The game.
 * @returns How often each classname is used in the map sources of the game.
 */
function countInMaps(mod: string): Map<string, number> {
  const directory = join(PROJECT_ROOT, 'data', mod, 'maps');
  const counts = new Map<string, number>();

  if (!existsSync(directory)) {
    return counts;
  }

  for (const file of readdirSync(directory).filter((name) => name.endsWith('.map'))) {
    for (const [, classname] of readFileSync(join(directory, file), 'latin1').matchAll(/^"classname" "(\w+)"/gm)) {
      counts.set(classname, (counts.get(classname) ?? 0) + 1);
    }
  }

  return counts;
}

/**
 * @param mod The game.
 * @returns The entity classes the game registers, by classname.
 */
async function loadEntityClasses(mod: string): Promise<Map<string, EntityClass>> {
  await import(`../source/game/${BASE_GAME}/GameAPI.ts`); // first, the modules import each other

  const { ServerGameAPI } = await import(`../source/game/${mod}/GameAPI.ts`) as typeof import('../source/game/id1/GameAPI.ts');

  return new Map([...ServerGameAPI._entityRegistry.iterateAll()].map((entityClass) => [entityClass.classname, entityClass]));
}

/**
 * @param definitions What goes into the file.
 * @returns The text of the file.
 */
function format(definitions: readonly Definition[]): string {
  const blocks = definitions.map(({ lines }) => `/*${lines.join('\n').replace(/\n{2,}/g, '\n\n').trimEnd()}\n*/\n`);

  return `// Made from the QUAKED comments in the game code by scripts/sync-entities-def.mts of the engine. Change them there.\n\n${blocks.join('\n')}`;
}

const [mod] = process.argv.slice(2).filter((argument) => !argument.startsWith('--'));

if (mod === undefined || !existsSync(join(PROJECT_ROOT, 'source/game', mod, 'GameAPI.ts'))) {
  console.error('Usage: node --import tsx scripts/sync-entities-def.mts <mod> [--check]');
  process.exit(2);
}

const entityClasses = await loadEntityClasses(mod);
const own = readDefinitions(mod);
const all = new Map(mod === BASE_GAME ? own : [...readDefinitions(BASE_GAME), ...own]);

for (const definition of all.values()) {
  const entityClass = entityClasses.get(definition.classname);

  if (entityClass === undefined) {
    errors.push(`${definition.place}: the game does not register ${definition.classname}`);
  } else {
    checkBox(definition, entityClass);
  }
}

const used = countInMaps(mod);
const undescribed = [...entityClasses.keys()].filter((classname) => !all.has(classname));

for (const classname of undescribed.filter((name) => used.has(name))) {
  errors.push(`${classname} has no QUAKED comment, and maps use it ${used.get(classname)} times`);
}

if (errors.length > 0) {
  console.error(`${errors.join('\n')}\n\nNothing written.`);
  process.exit(1);
}

const definitions = [...all.values()].sort((left, right) => Number(right.classname === 'worldspawn') - Number(left.classname === 'worldspawn')
  || (left.classname < right.classname ? -1 : 1));
const target = join(PROJECT_ROOT, 'data', mod, 'entities.def');
const text = format(definitions);
const unknown = [...used.keys()].filter((classname) => !entityClasses.has(classname) && !COMPILER_ENTITIES.test(classname));

console.log(`No QUAKED comment, right only for what is never placed in a map: ${undescribed.join(', ') || 'none'}`);
console.log(`In maps, but not registered by the game: ${unknown.join(', ') || 'none'}`);

if (process.argv.includes('--check')) {
  const isCurrent = existsSync(target) && readFileSync(target, 'utf8') === text;

  console.log(`${relative(PROJECT_ROOT, target)} is ${isCurrent ? 'up to date' : 'out of date'}`);
  process.exit(isCurrent ? 0 : 1);
}

writeFileSync(target, text);
console.log(`${relative(PROJECT_ROOT, target)}: ${definitions.length} entities`);
process.exit(0); // the modules of the game keep timers
