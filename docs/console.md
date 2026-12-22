# Console

Everything related to this is in:

* `Console.ts` (the text buffer and everything that prints to it)
* `ConsoleOverlay.ts` (the client's drop-down drawer and notification lines)
* `Cmd.ts`
* `Cvar.ts`
* `Key.ts`

## Text buffer and overlay

`common/Console.ts` (`Con`) is the output side and is the same in every realm: the text buffer, `Print`/`DPrint`/`PrintWarning`/
`PrintError`/`PrintSuccess`, capturing what a command prints (for rcon) and `ClearNotify()`. It is one instance per realm,
built without dependencies and given a clock and the `developer` switch through `Con.Init()`. A realm whose output is shown
somewhere else (a server worker prints to the console of the page) hands it over with `Con.useDelegate()`; everything the
shared code prints then goes there instead of into a buffer nobody sees.

Every finished line is also published as `console.print-line` with a severity: `PrintWarning` and `PrintError` reach the
browser's developer tools as `console.warn` and `console.error` (everything else as `console.info`; a production build strips
all `console.*` calls, see `vite.config.mjs`), and a dedicated server writes them to stderr instead of stdout. A line written by several calls takes the most serious of them.

`client/ConsoleOverlay.ts` is what shows the buffer and nothing else: `isOpen`, `forcedup`, `vislines`, the toggle and message
mode commands, and the `Draw*` methods below. Everything on this page called `ConsoleOverlay.isOpen`, `ConsoleOverlay.forcedup`, `ConsoleOverlay.vislines`,
`ConsoleOverlay.ToggleConsole_f`, `ConsoleOverlay.DrawNotify`, `ConsoleOverlay.DrawInput` or `ConsoleOverlay.DrawConsole` is a member of `ConsoleOverlay`.

## Console Frontend

The console is a Quake 3 Arena / Doom 3-style drop-down drawer, not the classic Quake 1 "one of
four destinations" model: it's an independent overlay (`ConsoleOverlay.isOpen`) that can pop open on top of
*either* live gameplay or the menu, renders above everything else on screen, and takes exclusive
keyboard focus while open — but doesn't pause the game behind it (world simulation and rendering
both keep running; only client-side input routing changes).

* `ConsoleOverlay.isOpen` is the single source of truth for whether the drawer is toggled open —
  independent of `Key.destination`, which continues to mean "what's active *underneath* the
  console" (`game`, `menu`, or `message`; the old `console` destination value is gone).
* `ConsoleOverlay.ToggleConsole_f` (bound to `` ` ``/`~` by default via `bind`, like any other command) just
  flips `ConsoleOverlay.isOpen` and releases pointer lock on open, so mouselook doesn't keep spinning the
  camera while you type.
* `Key.Event()` gives an open console dispatch priority over whichever destination is
  underneath: Escape closes it first (before touching the menu/game/message logic), and any key
  it doesn't consume as text (e.g. the toggle key itself) still executes its bound command, via
  the same `Key.consolekeys` typable-vs-bound-key split used before.
* `ConsoleOverlay.DrawNotify` draws the small recent-lines/chat-composition overlay shown when the console
  itself is closed (`Key.destination === game || message`).
* `ConsoleOverlay.DrawInput` draws the blinking input-line prompt, gated on `ConsoleOverlay.isOpen`.
* `ConsoleOverlay.DrawConsole` draws the whole panel (background, scrollback, input line) for a given slide
  height.
* The slide: `ConsoleOverlay.current` is how far the console has slid down (0 closed, 100 open) and
  `ConsoleOverlay.Update()` moves it toward its target at `scr_conspeed` lines per second, once per frame; it also
  decides `forcedup`, which is true while there is no connected game. `ConsoleOverlay.Draw()` is what the frame
  calls, after everything else including the menu, so the interactive console always ends up on top: the
  drawer while it is slid down, the notify lines otherwise. While the console is forced up and not opened by the
  player (`IsPassiveBackdrop()`) nothing of it is drawn, the menu is showing instead.
* Actual key handling (typing, history, tab-complete, scrollback) happens in `Key.Console`,
  exactly as before — only the routing around it changed.

### Console Background Customization

By default the engine will render the color-indexed `gfx/conback.lmp` with the version burned into it.

However, you can provide a `gfx/conback.png` as a fallback.

## Console Variables

Use the `Cvar` class to register console variables.

```js
SV.maxvelocity = new Cvar('sv_maxvelocity', '2000');
```

The `Cvar` class gives you a bunch of new features such as flags to control whether it’s read-only, it should be written to the config or whether it’s important to server logic.

You can also provide a description that will be shown in the help for it:

```js
Host.refreshrate = new Cvar('host_refreshrate', '0', Cvar.FLAG.ARCHIVE, 'Affects main loop sleep time, keep it at 0 for vsync-based timing. Vanilla recommendation is 60.');
```

Values in `boolean` will be translated into `'1'` and `'0'`. Read a variable with `string` or `value` (the number).

For all flags, check out `Cvar.FLAG`.

### Ranges

A variable can declare its range in a fifth argument (`CvarOptions`), and games pass the same to `RegisterCvar`:

```ts
this.fov = new Cvar('fov', '90', Cvar.FLAG.CHEAT, null, { min: 10, max: 170 });
this.planarReflections = new Cvar('r_planar_reflections', '1', Cvar.FLAG.ARCHIVE, 'Most planes a frame mirrors.', { min: 0, max: 4, integer: true });
```

A variable with `min`, `max` or `integer` is numeric. Every `set()` keeps it so, whoever calls it (the console, the
configuration, code, the worker sync, a savegame): a value outside the range becomes the limit, `integer` drops the
fraction toward zero, and something that is not a finite number (`foo`, `1e999`) is refused, the value stays. `set()` itself is quiet; the
console warns when it typed a value that was not kept as typed. The registration value must lie in the range. The
console prints the range with the variable, and a menu `Slider` without `min`/`max` spans it. So code that reads the
variable needs no clamp and no `NaN` or `Infinity` guard of its own; a limit that depends on something else (the hardware, the map,
another variable) stays with the code that knows it.

### The latch

A variable that is read only when a map starts (`r_envprobe_max`, the placement of reflection probes) gets
`Cvar.FLAG.LATCH`, Quake 2's `CVAR_LATCH`. While its realm runs a map, `set()` keeps a new value as `pending` (after the
range is applied) and leaves `string` and `value` alone; setting the value in effect again drops it. `Cvar.ApplyLatched()`
puts every pending value in effect as an ordinary change, and each realm calls it when its next map starts: the server
first thing in `SpawnServer`, before `server.spawning` and before the game is loaded, the client on the server data,
before the renderer sets up the map. While no map runs, a value applies at once. Whether a map runs is what the realm's
composition root tells `Cvar.realmState` (`isMapRunning()`: the server is active, the client has a world, a demo too).

- A pending value is announced as `cvar.latched`, not `cvar.changed`: the value in effect did not change. Applying it
  calls `onChange` and publishes `cvar.changed` like any change.
- The console prints both (`"r_envprobe_max" is "128", "64" on the next map`) and `- New values wait for the next map.`;
  `toggle` and `reset` act on the pending value, the warning about a clamped value compares with it.
- `config.cfg` saves the pending value, so a restart before the next map keeps it.
- A server variable mirrored on the page latches by the page's state and sends the pending value to the server, which
  latches it by its own and answers with both values, see [server-worker.md](server-worker.md#console-variables-and-commands).

### Reacting to a change

The code that owns a variable passes `onChange`; it is called after every change, before the bus events, and lives as
long as the variable:

```ts
GL.clear = new Cvar('gl_clear', '0', Cvar.FLAG.ARCHIVE, '1 = clear with magenta color, 0 = clear black', { onChange: initClear });
```

Everyone else listens on the event bus: `cvar.changed` (the name) or `cvar.changed.<name>` (the variable), see
[events.md](events.md). A game variable's `onChange` outlives the per-map game buses, which are wiped at every map.

### Variable commands

`reset <name or glob> [...]` restores variables to the value they were registered with: `reset r_ssr` or `reset r_*` (`*` any run of characters, `?` one character, case-insensitive). Read-only and currently blocked cheat variables are skipped with a warning.

`cvarlist [prefix or glob] [...]` lists variables with their flags (`A`rchive, `G`ame, `S`erver, `R`ead-only, `C`heat, `L`atch), values (a pending value after the one in effect: `128 -> 64`) and descriptions: all of them, or those matching any pattern, same globs as `reset`. A pattern without `*` or `?` is a prefix, so `cvarlist r_` equals `cvarlist r_*`.

## Console Commands

The command interface has changed significantly.

```js
Cmd.AddCommand('status', Host.Status_f);
Cmd.AddCommand('map', Host.Map_f);
```

**NOTE**: Make sure to always suffix the functions that are supposed to be console command handlers with `_f`.

We no longer support `Cmd.argv`, `Cmd.client` etc. In order to allow parallel servers and asynchroneous processing of commands, we provide context for console commands in `this`, it will be a `ConsoleCommand` instance.

The following should give you the idea on the console command structure:

```js
Host.Map_f = function(mapname, ...spawnparms) {
  if (mapname === undefined) {
    Con.Print('Usage: map <map>\n');
    return;
  }

  if (this.client) {
    return;
  }

  /* … */
};
```

You can see that the command line is parsed and tokens are mapped to the function’s arguments accordingly.

In case you need the full command line, you can use `this.args`.
The name is stored in `this.command`, the arguments are kept in `this.argv` for convenient’s sake. If the command arrived through a forward, the issuer is available in `this.client`, an instance of `ServerClient`.

In server commands that are invoked by the client on the frontend, use `this.forward()` to forward the command to the server.

```js
Host.Fly_f = function() {
  if (this.forward()) {
    return;
  }

  /* … */
};
```

A call to `this.forward()` will return true, when the command has been forwarded.

It’s also possible to register a console command handler class based on `ConsoleCommand`. You then have to override `run()`.

For example:


```js
class EchoConsoleCommand extends ConsoleCommand {
  run() {
    Con.Print(`${this.args}\n`);
  }
};

/* … */

Cmd.AddCommand('echo', EchoConsoleCommand);
```

This is useful when a set of commands share a common prolog or logic.

### Command buffer and scripts

`Cmd.text` is the command buffer; `Cmd.Execute()` runs it once a frame. `wait` stops it until the next frame. `exec`
reads its file asynchronously, and the rest of the buffer waits for it: the file's commands run before whatever
followed the `exec`, as in Quake. Both hosts boot with `exec better-quake.rc`, which execs the saved `config.cfg` and
`autoexec.cfg` and then runs `stuffcmds`, so a `+` argument of the command line overrides a variable the configuration
saved. A host that shuts down drops what is still in the buffer (`Cmd.ClearBuffer()`) before it writes `config.cfg`:
whatever followed a `quit`, the release of the key that typed it included, never runs, as in Quake, whose process
ended there.

### Conventions

- **A command that does not use its context** is a static method declared `this: void` (`static Quit_f(this: void): void`), so `Cmd.AddCommand('quit', ClientHost.Quit_f)` does not trip `@typescript-eslint/unbound-method`.
- **A command that does** (`this.client`, `this.forward()`, `this.command`) is a `ConsoleCommand` subclass, the way `Cmd.Exec_f` and `ClientHost.Savegame_f` are: `static Foo_f = class FooConsoleCommand extends ConsoleCommand { override run(...) {} }`. A `this: ConsoleCommand` method is flagged at every registration. A test runs the class with `runConsoleCommand` (`test/support/consoleCommands.ts`) or through `Cmd.ExecuteString`.
- **A cheat command** that acts on the server forwards itself and is checked there (`if (command.forward() || this.cheatsDisabled(command))` in `ServerHost`). One that acts on its own realm alone, as `eb_publish` and `eb_topics` act on the realm's event bus, asks `Cvar.CheatsAllowed()`, the rule cheat variables follow.
- **Variables live with the class that reads them.** A group of variables with several readers is a `<Group>Cvars` class (`ClientCvars`, `ViewCvars`, `RendererCvars`) with a `register()` method that creates them in the order `cvarlist` shows them; its owner calls `register()` once at startup. Such a file imports `Cvar` and nothing that could import it back.
