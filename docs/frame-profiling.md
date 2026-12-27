# Frame Profiling

Where a frame of the browser client spends its time, measured in the running game: `r_speeds` shows it on the screen,
`r_profile` prints it to the console, `r_bench` compares settings at the spot the player stands. The code is
`client/FrameProfiler.ts` (the sections and their times), `client/FrameBenchmark.ts` (`r_bench`) and
`client/BenchReport.ts` (its table).

For a comparison of two builds at fixed views, outside the game, use `scripts/renderer-capture/gpu-bench.mjs`
(`browser-verification.md`, section 9).

The server measures its own frame with `sv_speeds` ([below](#server-sv_speeds)), and `scripts/measure-horde.mts` runs a
server with a horde of monsters in Node and prints those numbers per section ([below](#the-horde-benchmark)).

## `r_speeds`

`r_speeds 1` shows the frame rate only. `r_speeds 2` shows the frame rate, the counters of the frame and a table of the
sections of the frame. The counters:

- the brush draw calls, triangles, vertices, buffers and texture binds, and the polygons of the models;
- the **model draw calls** (alias, mesh and skeletal models; a skeletal model draws once per material) and those into
  the shadow maps, where all casters of a skeletal mesh are one draw;
- **`d of v visible entities drawn`**: `v` is the entities with a model the view hands to its opaque pass, `d` those of
  them a draw call was made for, the culled ones left out (the mirrored views do not count, their draws do);
- the transparent items, the scene color and depth copies, the point lights with a shadow;
- the **bytes received** from the server in the frame (all messages the client read before drawing it).

The table:

```
section                    cpu ms  worst gpu ms calls
draw                         0.32   0.61   0.75
  scene                      0.07   0.11   0.01
    world                    1.18   1.90   4.17
    transparent              0.42   0.70   0.20
      world surfaces         0.05   0.09   0.31  2.0
...
host                         0.01   0.02   0.00
  prediction                 1.63   2.40   0.00
  sound                      0.01   0.03   0.00
total cpu 5.73 ms, gpu 10.42 ms; 13.30 ms between frames (worst 27.1), 1.0 host frames each
most cpu: prediction 1.63 ms, most gpu: world 4.17 ms
```

- **Every number is the section's own time**, the sections nested in it left out, so all rows add up to the frame.
  A section that only groups others shows almost nothing itself.
- **cpu ms** is main-thread time per drawn frame, averaged over half a second. GL calls only queue commands, so a
  section that draws a lot can be cheap here.
- **worst** is the CPU time of the section in its slowest frame of that half second. A section with a small average
  and a large worst is a hitch, not a steady cost. When the worst time between frames is large and no section's worst
  explains it, the time went outside the engine's code (garbage collection, the browser, the compositor).
- **gpu ms** comes from `EXT_disjoint_timer_query_webgl2`. Chrome on the desktop has it, Firefox usually does not; the
  column then shows `-` and the total says so. Results arrive a few frames late and are counted in the window they
  arrive in.
- **calls** is how often the section ran per drawn frame, left empty for once.
- **host** is the host frame (network, client, local server, prediction, sound). It runs before the browser asks for
  the drawing and is measured on the CPU only, per drawn frame: two host frames between two drawn frames count twice.
- **msaa resolve** (under `post-process`) is the multisampled scene resolved into the textures the effects read, at
  the end of the scene: color and emissive, and the depth only while an effect that samples it is applied (the
  underwater fog).
- **planar reflections** (under `scene`, before `setup`) is the mirrored views of the frame's planes, of liquids and of
  surfaces with the `mirrorDistort` key (`docs/reflections.md`, "Planar reflections"): `mirrored view`, with the sections of
  what it draws nested in it (`brush models`, `alias models`, ...), and `compose`, which joins a picture with its glow
  and fills its mip levels for the blur; their calls are the planes drawn.
  `gpu-bench.mjs` times it apart from the scene (`+ … mirrored`): the scene's timer starts after it, at the small view of screen-space
  reflections or at `PostProcess.begin` when there is none.
- **planar occlusion** (under `scene`, after the opaque pass) is the occlusion queries that tell which of the frame's
  candidate planes the opaque scene hides, for the next frames' choice: a few boxes drawn without color.
- **frame uniforms** (under `scene`, after `planar reflections`) is the upload of the camera, light and fog values every
  program of the frame shares.
- **screen-space reflections** (under `scene`, after `frame uniforms`, before `setup`) is `r_ssr`'s small view of the
  opaque scene and the passes over it (`docs/reflections.md`, "Screen-space reflections"): `small view`, with the
  sections of what it draws nested in it (`world`, `brush models`, ...), `depth pyramid`, `march`, `temporal` and
  `composite`. Nothing nested runs while `r_ssr` or `r_envprobe` is 0; otherwise all of it runs whether or not something in view
  reflects.
- **reflection write-back** (under `scene`, after `planar occlusion`, before the blended passes) is their result blended
  over the scene, and the copy of the scene's depth it reads, which the blended passes then use as well.
- **reflected picture** (under `transparent`) is the picture of the opaque scene liquids and glass march through for
  their reflection, made once before the first blended item that may use it.
- **env probes** (a row of its own before `scene`) is the runtime bake of the reflection probes
  (`docs/reflections.md`, "Baking"): the faces of the probes drawn this frame, and the readback of their ambient cubes.
  Large right after a map loads and after `r_envprobe_rebake`, near zero once every probe is baked.

`r_speeds 3` is `r_speeds 2` and also calls `gl.finish()` at every section border while drawing, so the CPU column
includes waiting for the GPU. It is the fallback without timer queries; it slows the frame down and leaves the GPU idle
between sections, so compare the rows with each other, not with the frame rate of `r_speeds 2`. Nothing is measured
below `r_speeds 2`.

`r_profile` prints the table of the last half second to the console, to copy it out.

## `r_bench`

```
r_bench [frames] [rounds] [cvar ...]
r_bench stop
```

Measures the settings as they are, then with every named cvar set to 0, one at a time, then all of them at 0, and
prints one table. Without cvars it takes `gl_msaa`, `r_shadows`, `r_shadow_point`, `r_refraction` and `r_bloom`. A cvar
that is 0 already is left out, a name that is no cvar stops it before it starts.

- **Stand still while it runs.** The numbers depend on what is in view.
- Every variant first waits 30 frames (a changed `gl_msaa` builds new targets, GPU times arrive late), then measures
  `frames` drawn frames (default 120).
- The variants are measured `rounds` times (default 2), one after the other in each round, so a drift (a GPU that warms
  up and clocks down) hits all of them alike. The table shows the mean of the rounds; **spread** is how far the GPU
  time of the rounds lay apart, and a **dgpu** (GPU time less the first row) below it is noise.
- The section columns (`scene`, `world`, `transp`, `sky`, `shadow`, `post`) include what is nested in them.
- Below the table, every variant lists the three sections whose own GPU time changed most against the first row.
- `r_speeds 2` is set while it runs. Every cvar is put back at the end, by `r_bench stop`, and when the game ends during
  the run.

## Server: `sv_speeds`

`sv_speeds 1` times the server frame by section and prints, once a second of the server's clock:

```
sv_speeds: 20 frames, 37.92 ms per frame (messages 0.03, players 10.80, physics 26.74, sends 0.34, other 0.01)
  edicts 447 in use of 447, 112 bytes per client datagram, 0 entity updates waiting
  paths 156.0 asked and 156.0 answered per second, 8 open
```

- **messages** is reading the clients' messages (`Server.RunClients`), which queues their usercmds.
- **players** is the players' thinks and movement (`ServerClientPhysics.physicsClient`): every queued usercmd through
  pmove, summed over the players.
- **physics** is the rest of `ServerPhysics.physics`: the game's frame and every other entity's physics and thinks,
  monsters' movement and AI included.
- **sends** is building and sending the clients' datagrams and reliable messages, summed over the clients.
- **other** is the rest: new connections, and the cheats and commands that wait for the frame (`ent_create` places its
  entities there).
- The second line counts the edicts in use and allocated (`num_edicts`), the average size of a client datagram, and the
  entity updates the last datagrams had no room for (`ServerMessages`, they wait for the next).
- The third line, on a map with a navigation mesh, counts the paths the game asked for and those the navigation worker
  answered, per second, and the requests still open.

It works wherever the server runs: on the dedicated server, in the browser's server worker (the console shows the
worker's output) and in a single process. `ServerSpeeds` (`server/ServerSpeeds.ts`) does it; with the variable at 0
every call returns after a check of a flag. `host_speeds` keeps its meaning, a `console.profile` of the frame.

## The horde benchmark

```
node --import tsx --import ./scripts/drop-console.mts scripts/measure-horde.mts [map=hw_e1m2] [monsters=500] [clients=1] ...
```

Runs the server of the dedicated server in Node on a map, with `clients` stub players and `monsters` monsters chasing
them, and prints the mean, the median and the 95th percentile of every `sv_speeds` section over `frames` frames, with the edicts,
the bytes per client datagram, the entity updates left waiting, the paths per second and the heap (`json=1` prints
one JSON line instead). It loads the real game (Hellwave by default, on `librequake`) and the navigation worker, but no
client: the stubs sign on, turn on `god`, place the horde with the `ent_create` cheat from vantage points spread over
the map, and then stand still or run in circles (`motion=circle`). Every argument and how the horde is placed is
described at the top of the script.

- **`--import ./scripts/drop-console.mts`** drops every `console.*` call as the source loads, as a production build does.
  Without it the assertions and debug output are timed too, and they hit some sections far harder than others (at 250
  monsters `players` measured 9.5 ms instead of 1.5).
- **Run it alone, one run at a time**, on the same cores (`taskset -c`, on a CPU with fast and slow cores the fast
  ones). Two runs side by side measured 18% less per frame than one alone, because a busier CPU clocks higher.
- Compare the **mean** with few monsters: they think every second frame, so cheap and expensive frames alternate and the
  median jumps between the two. The means of the two halves of a run tell whether the horde has settled.
- `pace=realtime` (default) runs at 20 frames per second, as a server does, so the navigation worker answers at its
  real rate; `pace=fast` runs the frames back to back, for a quick look.
- `monsters placed` can be lower than asked: `ent_create` only uses free spots the player can see, and a map holds
  only so many. More vantage points (`spread=`) place more; `hw_e1m2` takes 1000 `monster_army` with `spread=200`.
- `moves=3` has every stub send three usercmds per server frame, as a client at 60 frames per second does. The default is one, which
  makes `players` look cheaper than it is in a game: the server moves a player once per command.
- For attribution, run it under `node --cpu-prof` with both imports and open the profile in Chrome's DevTools; with
  `--expose-gc` the heap is measured after a collection.
- It reads the game directory's configuration as the dedicated server does, and never writes it.

On the client, `ent_create <classname> [count]` (with `sv_cheats 1`) places a horde in front of the player, and
`r_speeds 2` shows what it costs to draw.

## Adding a section

```ts
FrameProfiler.begin('world');
brushRenderer.render(worldEntity.model, worldEntity, 0);
FrameProfiler.end();
```

- A section is named by its string; the same name inside the same parent adds to the same row. Several call sites can
  open the same name, and a section can open different ones (`R.DrawEntitiesOnList` opens one per model renderer,
  `ModelRenderer.profileName`).
- `begin` and `end` pair up within one task. **Never across an `await`**: the browser can draw a frame in between,
  which resets the open sections (`ClientHost.RunFrame` opens `host` after `Host.BeginFrame`, not around it).
- While `r_speeds` is below 2 a section costs a check of a flag. From 2 on, each one costs two `performance.now()` calls
  and, while drawing, a timer query; a section per item in a loop of hundreds distorts what it measures. Group by kind
  instead, as `TransparentPass` does.
- Timer queries cannot nest: opening a section ends the query of the one around it and closing it starts a new one, so
  every section's GPU time is its own. Nothing else may run a `TIME_ELAPSED` query while `r_speeds` is 2 or more, which is why
  `gpu-bench.mjs` needs it off.
