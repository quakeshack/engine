import Cvar from '../../../common/Cvar.ts';

/**
 * The console variables of the renderer: what it draws, how it lights it and what effects it adds. `register()`
 * creates them when the renderer starts, and everything that needs one reads it from here. The only thing this file
 * imports is `Cvar`, which cannot import it back, so reading a variable never depends on the order modules load in.
 */
export class RendererCvars {
  /** `r_fullbright`: ignore lightstyles and lightmaps, a cheat. */
  fullbright: Cvar = null!;

  /** `r_interpolation`: interpolate animated textures and lightstyles between their steps. */
  interpolation: Cvar = null!;

  /** `gl_flashblend`: draw dynamic lights as coronas instead of lighting the surfaces they reach. */
  flashblend: Cvar = null!;

  /** `r_novis`: 0 uses the PVS, 1 reveals every leaf, 2 uses the PHS, a cheat. */
  novis: Cvar = null!;

  /** `r_fog_color`: global fog color as "R G B" in the 0 to 255 range. */
  fog_color: Cvar = null!;

  /** `r_fog_start`: distance where linear fog begins. */
  fog_start: Cvar = null!;

  /** `r_fog_end`: distance where linear fog is opaque. */
  fog_end: Cvar = null!;

  /** `r_fog_density`: density of exponential fog. */
  fog_density: Cvar = null!;

  /** `r_fog_mode`: 0 linear, 1 exp, 2 exp2, -1 off. */
  fog_mode: Cvar = null!;

  /** `r_waterwarp`: distort the view while the camera is inside a liquid. */
  waterwarp: Cvar = null!;

  /** `r_drawentities`: draw entities at all, a cheat. */
  drawentities: Cvar = null!;

  /** `r_drawviewmodel`: draw the weapon model in front of the view. */
  drawviewmodel: Cvar = null!;

  /** `r_drawturbulents`: draw liquid surfaces, a cheat. */
  drawturbulents: Cvar = null!;

  /** `r_underwater_fog_density`: density exponent of the underwater fog effect, a cheat. */
  underwater_fog_density: Cvar = null!;

  /** `r_sprite_memory`: megabytes of video memory one image sprite may take, bigger ones are reduced in size. */
  spriteMemory: Cvar = null!;

  /** `r_speeds`: 1 shows the frame rate, 2 also the draw call counters and the CPU and GPU time of every section of the frame. */
  speeds: Cvar = null!;

  /** `gl_polyblend`: tint the whole view with the damage, pickup and liquid color. */
  polyblend: Cvar = null!;

  /** `gamma`: brightness of the display, clamped to 0.5 to 1 when the frame's uniforms are written. */
  gamma: Cvar = null!;

  /** `gl_cshiftpercent`: how strongly the color shifts tint the view, in percent. */
  cshiftpercent: Cvar = null!;

  /** `gl_nocolors`: do not apply the player's shirt and pants colors to other players. */
  nocolors: Cvar = null!;

  /** `r_bloom`: screen-space bloom post-process. */
  bloom: Cvar = null!;

  /** `r_bloom_strength`: additive bloom intensity. */
  bloomStrength: Cvar = null!;

  /** `r_bloom_sky_strength`: sky contribution to the bloom emissive target. */
  bloomSkyStrength: Cvar = null!;

  /** `r_bloom_dlight_strength`: dynamic-light surface contribution to the bloom emissive target. */
  bloomDlightStrength: Cvar = null!;

  /** `r_bloom_specular_strength`: specular reflection contribution to the bloom emissive target. */
  bloomSpecularStrength: Cvar = null!;

  /** `r_bloom_downsample`: bloom buffer downsample divisor. */
  bloomDownsample: Cvar = null!;

  /** `r_bloom_debug`: bloom debug preview mode. */
  bloomDebug: Cvar = null!;

  /** `r_refraction`: strength scale of the refraction of liquids and glass, 0 turns it off. */
  refraction: Cvar = null!;

  /** `r_refraction_distance`: how far away liquids and glass still refract, 0 for no limit. */
  refractionDistance: Cvar = null!;

  /** `r_ssr`: whether what reflects shows what is on screen, with the reflection probe where the ray misses. */
  ssr: Cvar = null!;
  /** `r_ssr_rows`: most rows screen-space reflections are traced at; a scene of twice as many or fewer is traced at half its size. */
  ssrRows: Cvar = null!;
  /** `r_ssr_debug`: shows a stage of the screen pass over opaque surfaces instead of the picture, see `docs/reflections.md`. */
  ssrDebug: Cvar = null!;

  /** `r_planar_reflections`: most planes a frame renders a mirrored view of for its liquids, mirrors and glass, 0 to 4. */
  planarReflections: Cvar = null!;
  /** `r_refractreflect_scale`: size of a mirrored view's picture as a share of the scene's (FTE's name). */
  refractReflectScale: Cvar = null!;
  /** `r_planar_reflections_debug`: shows the mirrored view's picture instead of the reflection of what has one. */
  planarReflectionsDebug: Cvar = null!;
  /** `r_planar_reflections_distance`: how far from the eye a surface's planar picture has faded to its probe, 0 for never. */
  planarReflectionsDistance: Cvar = null!;

  /** `r_envprobe`: the master switch of every reflection; 0 acts at once, turning it on waits for the next map. */
  envProbe: Cvar = null!;

  /** `r_envprobe_max`: most probes the automatic placement makes. */
  envProbeMax: Cvar = null!;

  /** `r_envprobe_spacing`: grid step of the automatic placement, in units. */
  envProbeSpacing: Cvar = null!;

  /** `r_envprobe_size`: edge of a probe face in texels. */
  envProbeSize: Cvar = null!;

  /** `r_envprobe_strength`: scales every reflection: probe, planar picture and screen alike. */
  envProbeStrength: Cvar = null!;

  /** `r_envprobe_emissive`: how much brighter glowing surfaces are in a reflection (probe, screen, planar) than lit ones. */
  envProbeEmissive: Cvar = null!;

  /** `r_envprobe_entities`: scales the probe reflection on models, 0 keeps their highlight of the nearest static light. */
  envProbeEntities: Cvar = null!;

  /** `r_envprobe_faces`: faces a probe re-bake renders per frame. */
  envProbeFaces: Cvar = null!;

  /** `r_envprobe_variants`: bakes of different light states kept per probe. */
  envProbeVariants: Cvar = null!;

  /** `r_envprobe_blend_distance`: how far outside its box a probe's influence fades out, in units. */
  envProbeBlendDistance: Cvar = null!;

  /** `r_envprobe_occlusion`: strength of specular occlusion on the probe reflection. */
  envProbeOcclusion: Cvar = null!;


  /** `r_envprobe_ambient`: how much the ambient cube shapes the brightness of each side of a model's ambient light. */
  envProbeAmbient: Cvar = null!;

  /** `r_envprobe_probelight`: `probeLight` of world materials without the key. */
  envProbeProbeLight: Cvar = null!;

  /** `r_envprobe_parallax`: whether reflections are corrected for where the camera is against the probe, see `docs/reflections.md`. */
  envProbeParallax: Cvar = null!;

  /** `r_envprobe_debug`: shows the probes themselves instead of the lit surface, see `docs/reflections.md`. */
  envProbeDebug: Cvar = null!;

  /**
   * Creates the variables, in the order `cvarlist` shows them. Called once by `R.Init()` when the renderer starts.
   */
  register(): void {
    this.waterwarp = new Cvar('r_waterwarp', '1');
    this.fullbright = new Cvar('r_fullbright', '0', Cvar.FLAG.CHEAT);
    this.drawentities = new Cvar('r_drawentities', '1', Cvar.FLAG.CHEAT);
    this.drawviewmodel = new Cvar('r_drawviewmodel', '1');
    this.drawturbulents = new Cvar('r_drawturbulents', '1', Cvar.FLAG.CHEAT);
    this.novis = new Cvar('r_novis', '0', Cvar.FLAG.CHEAT);
    this.speeds = new Cvar('r_speeds', '0', Cvar.FLAG.NONE, '1 shows the frame rate. 2 also shows draw call counters and the CPU and GPU time of every section of the frame, averaged over half a second. 3 also waits for the GPU at every section border, for browsers without GPU timer queries; this slows the frame down. r_profile prints the table to the console.', { min: 0, max: 3, integer: true });
    this.spriteMemory = new Cvar('r_sprite_memory', '64', Cvar.FLAG.ARCHIVE, 'Megabytes of video memory one image sprite (GIF, PNG, WebP) may take, mip levels included. Bigger sprites are halved in size until they fit, applies to sprites loaded afterwards.');
    this.polyblend = new Cvar('gl_polyblend', '1');
    this.cshiftpercent = new Cvar('gl_cshiftpercent', '100');
    this.gamma = new Cvar('gamma', '0.8', Cvar.FLAG.ARCHIVE | Cvar.FLAG.CHEAT, null, { min: 0.5, max: 1 }); // not Quake's 1, which looks too dark here
    this.flashblend = new Cvar('gl_flashblend', '0');
    this.nocolors = new Cvar('gl_nocolors', '0');
    this.bloom = new Cvar('r_bloom', '0', Cvar.FLAG.NONE, 'Screen-space bloom post-process, 0 = off, 1 = on.');
    this.bloomStrength = new Cvar('r_bloom_strength', '0.8', Cvar.FLAG.NONE, 'Additive bloom intensity.');
    this.bloomSkyStrength = new Cvar('r_bloom_sky_strength', '0.33', Cvar.FLAG.NONE, 'Sky contribution added to the bloom emissive target. Lower than 1 keeps the sky glow subtle.', { min: 0 });
    this.bloomDlightStrength = new Cvar('r_bloom_dlight_strength', '0.33', Cvar.FLAG.NONE, 'Dynamic-light surface contribution added to the bloom emissive target, only while r_bloom is on. Set to 0 to disable.', { min: 0 });
    this.bloomSpecularStrength = new Cvar('r_bloom_specular_strength', '0.33', Cvar.FLAG.NONE, 'Highlight and reflection contribution added to the bloom emissive target, only while r_bloom is on. Set to 0 to disable.', { min: 0 });
    this.bloomDownsample = new Cvar('r_bloom_downsample', '4', Cvar.FLAG.NONE, 'Bloom buffer downsample divisor.', { min: 1, max: 8, integer: true });
    this.bloomDebug = new Cvar('r_bloom_debug', '0', Cvar.FLAG.NONE, 'Bloom debug preview: 0 = off, 1 = emissive, 2 = extract, 3 = blur, 4 = all.', { min: 0, max: 4, integer: true });
    this.interpolation = new Cvar('r_interpolation', '1', Cvar.FLAG.NONE, 'Interpolation of textures and animation groups, 0 - off, 1 - on');
    // fog controls (TODO: make that a cheat, but resetting cvar to default is done after Fog.NewMap, so need to rethink the order of operations)
    this.fog_color = new Cvar('r_fog_color', '128 128 128', Cvar.FLAG.NONE, 'Fog color: R G B (0-255)');
    this.fog_start = new Cvar('r_fog_start', '128', Cvar.FLAG.NONE, 'Fog start distance (linear)');
    this.fog_end = new Cvar('r_fog_end', '4096', Cvar.FLAG.NONE, 'Fog end distance (linear)');
    this.fog_density = new Cvar('r_fog_density', '0.01', Cvar.FLAG.NONE, 'Fog density (for exp/exp2)');
    this.fog_mode = new Cvar('r_fog_mode', '-1', Cvar.FLAG.NONE, 'Fog mode: 0=linear, 1=exp, 2=exp2, -1=disable', { min: -1, max: 2, integer: true });

    // fog controls for underwater fog effect (post-process)
    this.underwater_fog_density = new Cvar('r_underwater_fog_density', '0.01', Cvar.FLAG.CHEAT, 'Fog density exponent for the underwater fog effect.');

    this.refraction = new Cvar('r_refraction', '1', Cvar.FLAG.ARCHIVE, 'Refraction of translucent liquids and glass that opt in: 0 = off, other values scale its strength.', { min: 0 });
    this.refractionDistance = new Cvar('r_refraction_distance', '1024', Cvar.FLAG.ARCHIVE, 'Distance in units up to which liquids and glass refract, fading out before it; farther ones are blended, which saves a copy of the scene. 0 = no limit.');

    this.ssr = new Cvar('r_ssr', '1', Cvar.FLAG.ARCHIVE, 'Screen-space reflections: what reflects shows what is on screen where its reflected ray meets it, the reflection probe elsewhere. 0 = probe only.');
    this.ssrRows = new Cvar('r_ssr_rows', '360', Cvar.FLAG.ARCHIVE, 'Screen-space reflections: most rows of pixels they are traced at, never more than half the picture\'s. Fewer are faster and softer.', { min: 90, max: 2160, integer: true });
    this.ssrDebug = new Cvar('r_ssr_debug', '0', Cvar.FLAG.CHEAT, 'Screen-space reflection debugging on opaque surfaces: 1 = how much the screen replaces the probe (white: all of it), 2 = the screen\'s reflection alone, 3 = where the rays hit, as screen coordinates in red and green.', { min: 0, max: 3, integer: true });
    this.planarReflections = new Cvar('r_planar_reflections', '1', Cvar.FLAG.ARCHIVE, 'Planar reflections: most planes a frame renders the mirrored scene for (reflecting liquids, and mirrors and glass with mirrorDistort), the ones that cover the most of the screen first; the others reflect their probe. 0 = none.', { min: 0, max: 4, integer: true });
    this.refractReflectScale = new Cvar('r_refractreflect_scale', '0.5', Cvar.FLAG.ARCHIVE, 'Size of the picture of a planar reflection as a share of the scene\'s.', { min: 0.125, max: 1 });
    this.planarReflectionsDebug = new Cvar('r_planar_reflections_debug', '0', Cvar.FLAG.CHEAT, 'Planar reflection debugging: 1 = liquids, mirrors and glass that have a picture show the mirrored scene alone, without Fresnel or their own color, black where the picture has nothing.', { min: 0, max: 1, integer: true });
    this.planarReflectionsDistance = new Cvar('r_planar_reflections_distance', '512', Cvar.FLAG.ARCHIVE, 'Planar reflections: units from the eye at which a surface reflects its probe instead of the mirrored picture, fading over the last quarter before it; a plane all of whose surfaces are farther gets no picture. 0 = no limit.');
    this.envProbe = new Cvar('r_envprobe', '1', Cvar.FLAG.ARCHIVE, 'Every reflection (probes, planar, screen-space), with probes placed from the env_cubemap entities of a map or automatically. 0 = none, at once; turning it on takes effect on the next map.');
    this.envProbeMax = new Cvar('r_envprobe_max', '128', Cvar.FLAG.LATCH, 'Most reflection probes the automatic placement makes.');
    this.envProbeSpacing = new Cvar('r_envprobe_spacing', '512', Cvar.FLAG.LATCH, 'Grid step of the automatic reflection probe placement, in units; a map overrides it with the worldspawn key _qs_envprobe_spacing.');
    this.envProbeSize = new Cvar('r_envprobe_size', '64', Cvar.FLAG.ARCHIVE, 'Edge of a reflection probe face in texels, rounded to a power of two. Bakes every probe again when it changes.', { min: 32, max: 256, integer: true });
    this.envProbeStrength = new Cvar('r_envprobe_strength', '1', Cvar.FLAG.NONE, 'Scales every reflection: the probe\'s, the planar picture and the screen\'s alike.');
    this.envProbeEmissive = new Cvar('r_envprobe_emissive', '3', Cvar.FLAG.NONE, 'How many times brighter glowing surfaces are in a reflection (a probe, the screen\'s, a planar picture) than in the lit scene. Bakes every probe again when it changes.');
    this.envProbeEntities = new Cvar('r_envprobe_entities', '1', Cvar.FLAG.NONE, 'Scales the reflection probe reflection on models; 0 = the highlight of the nearest static light, as before probes.');
    this.envProbeFaces = new Cvar('r_envprobe_faces', '1', Cvar.FLAG.NONE, 'Faces of a reflection probe that are baked per frame once the map is baked.', { min: 1, max: 6, integer: true });
    this.envProbeVariants = new Cvar('r_envprobe_variants', '4', Cvar.FLAG.NONE, 'Bakes of different light states kept per reflection probe, so a switched or cycling light shows a kept bake instead of baking again. 1 keeps none.', { min: 1, max: 8, integer: true });
    this.envProbeBlendDistance = new Cvar('r_envprobe_blend_distance', '64', Cvar.FLAG.LATCH, 'How far outside the room of a reflection probe its reflection fades out, in units: where the rooms of two probes meet, their reflections blend over this distance.', { min: 0 });
    this.envProbeOcclusion = new Cvar('r_envprobe_occlusion', '1', Cvar.FLAG.NONE, 'Strength of specular occlusion: surfaces darker than the spot a reflection probe was baked at reflect less. 0 = off.', { min: 0, max: 1 });
    this.envProbeAmbient = new Cvar('r_envprobe_ambient', '1', Cvar.FLAG.NONE, 'How much the light around a model (the ambient cube of its reflection probes) shapes how bright each side of it is; the color stays the light grid\'s. 0 = flat, the same from every side.', { min: 0, max: 1 });
    this.envProbeProbeLight = new Cvar('r_envprobe_probelight', '0', Cvar.FLAG.NONE, 'Light from the surroundings added to world materials without a probeLight key.', { min: 0, max: 1 });
    this.envProbeParallax = new Cvar('r_envprobe_parallax', '1', Cvar.FLAG.NONE, 'Reflections follow the camera like a mirror: the probe\'s picture is fitted to the room with its baked distances (1), or only projected onto its box (0). HDR probes only.');
    this.envProbeDebug = new Cvar('r_envprobe_debug', '0', Cvar.FLAG.CHEAT, 'Reflection probe debugging: 1 = every reflecting surface is a mirror, 2 = tint by probe, 3 = mirror without box projection or parallax, 4 = the light around each surface (ambient cube), 5 = distance bands along the corrected direction (stay on the reflected walls when the correction is right).', { min: 0, max: 5, integer: true });
  }
}

const rendererCvars = new RendererCvars();

export default rendererCvars;
