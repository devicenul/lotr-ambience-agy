export type VariantId =
  | "mordor-dark"
  | "shire-light"
  | "shire-dark"
  | "hobbit-hole-light"
  | "hobbit-hole-dark"
  | "rivendell-light"
  | "rivendell-dark"
  | "minas-tirith-light"
  | "minas-tirith-dark"
  | "lothlorien-light"
  | "lothlorien-dark"
  | "moria-dark"
  | "grey-havens-light"
  | "grey-havens-dark"
  | "isengard-light"
  | "isengard-dark"
  | "edoras-light"
  | "edoras-dark"
  | "argonath-light"
  | "argonath-dark";

export type RealmId =
  | "mordor"
  | "shire"
  | "hobbit-hole"
  | "rivendell"
  | "minas-tirith"
  | "lothlorien"
  | "moria"
  | "grey-havens"
  | "isengard"
  | "edoras"
  | "argonath";

export type SfxRecipe =
  | "rumble"
  | "wind-gust"
  | "hiss"
  | "tremor"
  | "march"
  | "whistle"
  | "songbird"
  | "brook"
  | "cart"
  | "leaves"
  | "crickets"
  | "owl"
  | "crackle"
  | "firework"
  | "latch"
  | "simmer"
  | "quill"
  | "clock-tick"
  | "page-turn"
  | "clock-chime"
  | "clink"
  | "creak"
  | "waterfall"
  | "hoofbeats"
  | "drip"
  | "chime"
  | "banner"
  | "eagle"
  | "murmur"
  | "bell"
  | "torch"
  | "horn"
  | "footsteps"
  | "shimmer"
  | "pebble"
  | "drum"
  | "wave"
  | "seagull"
  | "sail-snap"
  | "bellows"
  | "anvil"
  | "crow"
  | "sheep-bleat"
  | "grass-sway"
  | "teacup-clink"
  | "harp-fifth"
  | "pebble-eddy"
  | "banner-snap"
  | "watch-bell"
  | "stone-whistle"
  | "crystal-chime"
  | "pebble-skitter"
  | "sub-groan"
  | "rigging-creak"
  | "dock-slap"
  | "anvil-strike"
  | "quench-hiss"
  | "volcanic-crack"
  | "chain-clank"
  | "horse-whinny"
  | "fire-crackle"
  | "hardanger-bow"
  | "paddle-dip";

export interface BedSpec {
  label: string;
  noise: "pink" | "brown";
  lowpassHz: number;
  bandpassHz: number;
  bandpassQ: number;
  lfoHz: number;
  lfoDepthHz: number;
  gain: number;
  reverbSend: number;
}

export interface SfxSpec {
  id: string;
  label: string;
  recipe: SfxRecipe;
  minSec: number;
  maxSec: number;
  cooldownSec: number;
  gain: number;
  freqScale?: number;
  durationScale?: number;
  reverbSend: number;
  rare?: boolean;
}

export interface VignetteSpec {
  title: string;
  modeName: string;
  rootMidi: number;
  scale: number[];
  voice: "flute" | "harp" | "cello" | "brass" | "bells";
  tempoSec: number;
  durationSec: number;
  motif: Array<[number, number]>; // [scaleDegreeIndex, beats]
  droneIntervals: number[];
  reverbSend: number;
}

export type ReverbProfile = "intimate" | "valley" | "citadel" | "cavern";

export interface SoundscapeSpec {
  variantId: VariantId;
  realm: RealmId;
  realmName: string;
  mode: "light" | "dark";
  tagline: string;
  reverbProfile: ReverbProfile;
  bed: BedSpec;
  sfx: [SfxSpec, SfxSpec, SfxSpec, SfxSpec, SfxSpec, SfxSpec, SfxSpec, SfxSpec];
  vignette: VignetteSpec;
}

export const REALM_LIST: Array<{
  id: RealmId;
  name: string;
  shortName: string;
  darkOnly: boolean;
}> = [
  { id: "mordor", name: "Mordor Plains", shortName: "Mordor", darkOnly: true },
  { id: "shire", name: "The Shire", shortName: "The Shire", darkOnly: false },
  { id: "hobbit-hole", name: "Hobbit Hole", shortName: "Hobbit Hole", darkOnly: false },
  { id: "rivendell", name: "Rivendell", shortName: "Rivendell", darkOnly: false },
  { id: "minas-tirith", name: "Minas Tirith", shortName: "Minas Tirith", darkOnly: false },
  { id: "lothlorien", name: "Lothlórien", shortName: "Lothlórien", darkOnly: false },
  { id: "moria", name: "Mines of Moria", shortName: "Moria", darkOnly: true },
  { id: "grey-havens", name: "The Grey Havens", shortName: "Grey Havens", darkOnly: false },
  { id: "isengard", name: "Isengard", shortName: "Isengard", darkOnly: false },
  { id: "edoras", name: "Edoras", shortName: "Edoras", darkOnly: false },
  { id: "argonath", name: "The Argonath", shortName: "Argonath", darkOnly: false },
];

export const SOUNDSCAPES: Record<VariantId, SoundscapeSpec> = {
  "mordor-dark": {
    variantId: "mordor-dark",
    realm: "mordor",
    realmName: "Mordor Plains",
    mode: "dark",
    tagline: "Ash-choked volcanic plateau beneath Mount Doom",
    reverbProfile: "cavern",
    bed: {
      label: "Volcanic Ash Draft",
      noise: "brown",
      lowpassHz: 340,
      bandpassHz: 110,
      bandpassQ: 1.4,
      lfoHz: 0.045,
      lfoDepthHz: 45,
      gain: 0.42,
      reverbSend: 0.35,
    },
    sfx: [
      { id: "magma-rumble", label: "Magma Rumble", recipe: "rumble", minSec: 12, maxSec: 26, cooldownSec: 10, gain: 0.48, freqScale: 0.85, reverbSend: 0.45 },
      { id: "basalt-wind", label: "Basalt Wind", recipe: "wind-gust", minSec: 9, maxSec: 20, cooldownSec: 7, gain: 0.36, freqScale: 0.75, reverbSend: 0.4 },
      { id: "ash-hiss", label: "Ash Hiss", recipe: "hiss", minSec: 11, maxSec: 24, cooldownSec: 8, gain: 0.24, freqScale: 0.9, reverbSend: 0.2 },
      { id: "deep-tremor", label: "Deep Tremor", recipe: "tremor", minSec: 22, maxSec: 45, cooldownSec: 18, gain: 0.42, freqScale: 0.8, reverbSend: 0.5 },
      { id: "iron-march", label: "Distant Iron March", recipe: "march", minSec: 28, maxSec: 55, cooldownSec: 24, gain: 0.22, freqScale: 0.9, reverbSend: 0.55 },
      { id: "spire-whistle", label: "Spire Whistle", recipe: "whistle", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.18, freqScale: 0.72, reverbSend: 0.55 },
      { id: "volcanic-crack", label: "Volcanic Crack", recipe: "volcanic-crack", minSec: 105, maxSec: 225, cooldownSec: 85, gain: 0.18, freqScale: 0.88, reverbSend: 0.56, rare: true },
      { id: "iron-chain-clank", label: "Iron Chain Clank", recipe: "chain-clank", minSec: 115, maxSec: 240, cooldownSec: 90, gain: 0.14, freqScale: 0.92, reverbSend: 0.58, rare: true },
    ],
    vignette: {
      title: "Shadow of Gorgoroth",
      modeName: "D Phrygian",
      rootMidi: 50,
      scale: [0, 1, 3, 5, 7, 8, 10, 12],
      voice: "brass",
      tempoSec: 1.35,
      durationSec: 18,
      motif: [[0, 2], [1, 1], [0, 2], [4, 2], [3, 1.5], [1, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.65,
    },
  },

  "shire-light": {
    variantId: "shire-light",
    realm: "shire",
    realmName: "The Shire",
    mode: "light",
    tagline: "Sunlit rolling meadows and gentle Hobbiton lanes",
    reverbProfile: "valley",
    bed: {
      label: "Pastoral Meadow Air",
      noise: "pink",
      lowpassHz: 780,
      bandpassHz: 420,
      bandpassQ: 0.9,
      lfoHz: 0.08,
      lfoDepthHz: 95,
      gain: 0.26,
      reverbSend: 0.2,
    },
    sfx: [
      { id: "meadow-breeze", label: "Meadow Breeze", recipe: "wind-gust", minSec: 9, maxSec: 20, cooldownSec: 7, gain: 0.28, freqScale: 1.15, reverbSend: 0.22 },
      { id: "songbirds", label: "Songbirds", recipe: "songbird", minSec: 8, maxSec: 18, cooldownSec: 6, gain: 0.22, freqScale: 1.05, reverbSend: 0.28 },
      { id: "babbling-brook", label: "Babbling Brook", recipe: "brook", minSec: 10, maxSec: 22, cooldownSec: 8, gain: 0.24, freqScale: 1.0, reverbSend: 0.25 },
      { id: "cart-wheels", label: "Distant Cart Wheels", recipe: "cart", minSec: 26, maxSec: 52, cooldownSec: 22, gain: 0.2, freqScale: 1.0, reverbSend: 0.2 },
      { id: "oak-leaves", label: "Oak Leaves", recipe: "leaves", minSec: 11, maxSec: 23, cooldownSec: 7, gain: 0.24, freqScale: 1.0, reverbSend: 0.18 },
      { id: "pastoral-hush", label: "Pastoral Hush", recipe: "wind-gust", minSec: 15, maxSec: 32, cooldownSec: 12, gain: 0.18, freqScale: 0.9, durationScale: 1.35, reverbSend: 0.28 },
      { id: "far-wain-rumble", label: "Far Cart Rumble", recipe: "cart", minSec: 95, maxSec: 210, cooldownSec: 75, gain: 0.13, freqScale: 0.78, reverbSend: 0.34, rare: true },
      { id: "distant-sheep", label: "Distant Sheep", recipe: "sheep-bleat", minSec: 110, maxSec: 235, cooldownSec: 85, gain: 0.14, freqScale: 1.0, reverbSend: 0.38, rare: true },
    ],
    vignette: {
      title: "Morning Over Bywater",
      modeName: "D Major",
      rootMidi: 62,
      scale: [0, 2, 4, 5, 7, 9, 11, 12, 14],
      voice: "flute",
      tempoSec: 0.92,
      durationSec: 17,
      motif: [[0, 1.5], [2, 1], [4, 1.5], [5, 1], [4, 1.5], [2, 1], [1, 1.5], [0, 2.5], [4, 1.5], [2, 1.5], [0, 2.5]],
      droneIntervals: [-12, -5],
      reverbSend: 0.42,
    },
  },

  "shire-dark": {
    variantId: "shire-dark",
    realm: "shire",
    realmName: "The Shire",
    mode: "dark",
    tagline: "Starlit hedgerows, glowing chimneys, and quiet fields",
    reverbProfile: "valley",
    bed: {
      label: "Quiet Night Meadow",
      noise: "pink",
      lowpassHz: 520,
      bandpassHz: 260,
      bandpassQ: 1.0,
      lfoHz: 0.055,
      lfoDepthHz: 60,
      gain: 0.24,
      reverbSend: 0.26,
    },
    sfx: [
      { id: "crickets", label: "Evening Crickets", recipe: "crickets", minSec: 8, maxSec: 18, cooldownSec: 6, gain: 0.18, freqScale: 0.95, reverbSend: 0.24 },
      { id: "tawny-owl", label: "Tawny Owl", recipe: "owl", minSec: 22, maxSec: 46, cooldownSec: 18, gain: 0.24, freqScale: 1.0, reverbSend: 0.48 },
      { id: "chimney-crackle", label: "Chimney Crackle", recipe: "crackle", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.22, freqScale: 0.9, reverbSend: 0.18 },
      { id: "night-breeze", label: "Night Breeze", recipe: "wind-gust", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.24, freqScale: 0.85, reverbSend: 0.3 },
      { id: "firework-pop", label: "Distant Firework Pop", recipe: "firework", minSec: 32, maxSec: 65, cooldownSec: 28, gain: 0.22, freqScale: 0.95, reverbSend: 0.55 },
      { id: "wooden-latch", label: "Wooden Latch", recipe: "latch", minSec: 25, maxSec: 52, cooldownSec: 20, gain: 0.18, freqScale: 1.0, reverbSend: 0.22 },
      { id: "distant-owl", label: "Distant Owl", recipe: "owl", minSec: 95, maxSec: 205, cooldownSec: 75, gain: 0.13, freqScale: 0.88, reverbSend: 0.56, rare: true },
      { id: "tall-grass-sway", label: "Tall Grass Sway", recipe: "grass-sway", minSec: 85, maxSec: 185, cooldownSec: 65, gain: 0.15, freqScale: 0.95, reverbSend: 0.3, rare: true },
    ],
    vignette: {
      title: "Lanterns of Hobbiton",
      modeName: "G Major",
      rootMidi: 55,
      scale: [0, 2, 4, 5, 7, 9, 11, 12, 14],
      voice: "harp",
      tempoSec: 1.05,
      durationSec: 17,
      motif: [[0, 1.5], [4, 1], [7, 1.5], [6, 1], [4, 1.5], [2, 1.5], [4, 1], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.48,
    },
  },

  "hobbit-hole-light": {
    variantId: "hobbit-hole-light",
    realm: "hobbit-hole",
    realmName: "Hobbit Hole",
    mode: "light",
    tagline: "Warm sunlit study inside Bag End with kettle and parchment",
    reverbProfile: "intimate",
    bed: {
      label: "Cozy Study Room Tone",
      noise: "brown",
      lowpassHz: 440,
      bandpassHz: 210,
      bandpassQ: 0.8,
      lfoHz: 0.04,
      lfoDepthHz: 30,
      gain: 0.22,
      reverbSend: 0.16,
    },
    sfx: [
      { id: "kettle-simmer", label: "Kettle Simmer", recipe: "simmer", minSec: 11, maxSec: 24, cooldownSec: 8, gain: 0.22, freqScale: 1.0, reverbSend: 0.16 },
      { id: "quill-scratch", label: "Quill Scratch", recipe: "quill", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.2, freqScale: 1.0, reverbSend: 0.14 },
      { id: "clock-tick", label: "Mantel Clock", recipe: "clock-tick", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.22, freqScale: 1.0, reverbSend: 0.18 },
      { id: "page-turn", label: "Page Turn", recipe: "page-turn", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.22, freqScale: 1.0, reverbSend: 0.14 },
      { id: "ember-settle", label: "Ember Settle", recipe: "crackle", minSec: 12, maxSec: 26, cooldownSec: 8, gain: 0.2, freqScale: 0.85, reverbSend: 0.18 },
      { id: "muffled-birdsong", label: "Muffled Birdsong", recipe: "songbird", minSec: 18, maxSec: 38, cooldownSec: 14, gain: 0.14, freqScale: 0.82, reverbSend: 0.3 },
      { id: "parchment-leaf", label: "Parchment Turn", recipe: "page-turn", minSec: 90, maxSec: 195, cooldownSec: 70, gain: 0.14, freqScale: 0.9, reverbSend: 0.16, rare: true },
      { id: "teacup-clink", label: "Teacup Clink", recipe: "teacup-clink", minSec: 105, maxSec: 220, cooldownSec: 80, gain: 0.12, freqScale: 1.0, reverbSend: 0.2, rare: true },
    ],
    vignette: {
      title: "There and Back Again",
      modeName: "C Major",
      rootMidi: 60,
      scale: [0, 2, 4, 5, 7, 9, 11, 12],
      voice: "harp",
      tempoSec: 0.98,
      durationSec: 16,
      motif: [[0, 1.5], [2, 1], [4, 1.5], [7, 2], [5, 1], [4, 1.5], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.34,
    },
  },

  "hobbit-hole-dark": {
    variantId: "hobbit-hole-dark",
    realm: "hobbit-hole",
    realmName: "Hobbit Hole",
    mode: "dark",
    tagline: "Crackling hearth, warm tea, and evening quiet under the Hill",
    reverbProfile: "intimate",
    bed: {
      label: "Warm Hearth Ambience",
      noise: "brown",
      lowpassHz: 390,
      bandpassHz: 180,
      bandpassQ: 0.9,
      lfoHz: 0.05,
      lfoDepthHz: 35,
      gain: 0.26,
      reverbSend: 0.2,
    },
    sfx: [
      { id: "hearth-crackle", label: "Hearth Crackle", recipe: "crackle", minSec: 7, maxSec: 16, cooldownSec: 5, gain: 0.28, freqScale: 1.0, reverbSend: 0.18 },
      { id: "glass-wind", label: "Wind on Round Glass", recipe: "wind-gust", minSec: 14, maxSec: 30, cooldownSec: 10, gain: 0.2, freqScale: 0.78, reverbSend: 0.26 },
      { id: "clock-chime", label: "Soft Clock Chime", recipe: "clock-chime", minSec: 32, maxSec: 65, cooldownSec: 28, gain: 0.2, freqScale: 1.0, reverbSend: 0.36 },
      { id: "teacup-clink", label: "Teacup Clink", recipe: "clink", minSec: 24, maxSec: 50, cooldownSec: 18, gain: 0.16, freqScale: 1.0, reverbSend: 0.22 },
      { id: "firework-thump", label: "Muffled Firework", recipe: "firework", minSec: 35, maxSec: 70, cooldownSec: 30, gain: 0.18, freqScale: 0.72, reverbSend: 0.4 },
      { id: "timber-creak", label: "Oak Timber Creak", recipe: "creak", minSec: 20, maxSec: 44, cooldownSec: 16, gain: 0.2, freqScale: 0.92, reverbSend: 0.2 },
      { id: "parchment-turn", label: "Parchment Turn", recipe: "page-turn", minSec: 90, maxSec: 195, cooldownSec: 70, gain: 0.14, freqScale: 0.88, reverbSend: 0.18, rare: true },
      { id: "distant-clock-chime", label: "Mantel Chime", recipe: "clock-chime", minSec: 120, maxSec: 240, cooldownSec: 95, gain: 0.13, freqScale: 0.92, reverbSend: 0.42, rare: true },
    ],
    vignette: {
      title: "Hearthside Tale",
      modeName: "A Dorian",
      rootMidi: 57,
      scale: [0, 2, 3, 5, 7, 9, 10, 12],
      voice: "cello",
      tempoSec: 1.15,
      durationSec: 18,
      motif: [[0, 2], [2, 1.5], [3, 1.5], [5, 2], [4, 1.5], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.4,
    },
  },

  "rivendell-light": {
    variantId: "rivendell-light",
    realm: "rivendell",
    realmName: "Rivendell",
    mode: "light",
    tagline: "Golden autumn terraces above cascading Bruinen waterfalls",
    reverbProfile: "valley",
    bed: {
      label: "Cascading Valley Falls",
      noise: "pink",
      lowpassHz: 960,
      bandpassHz: 520,
      bandpassQ: 0.75,
      lfoHz: 0.06,
      lfoDepthHz: 80,
      gain: 0.3,
      reverbSend: 0.42,
    },
    sfx: [
      { id: "waterfalls", label: "Valley Waterfalls", recipe: "waterfall", minSec: 10, maxSec: 22, cooldownSec: 8, gain: 0.28, freqScale: 1.05, reverbSend: 0.48 },
      { id: "autumn-leaves", label: "Autumn Leaves", recipe: "leaves", minSec: 9, maxSec: 20, cooldownSec: 6, gain: 0.24, freqScale: 1.05, reverbSend: 0.26 },
      { id: "canyon-breeze", label: "Canyon Breeze", recipe: "wind-gust", minSec: 11, maxSec: 24, cooldownSec: 8, gain: 0.26, freqScale: 1.1, reverbSend: 0.4 },
      { id: "woodland-birds", label: "Woodland Birds", recipe: "songbird", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.2, freqScale: 1.12, reverbSend: 0.42 },
      { id: "bridge-hoofbeats", label: "Bridge Hoofbeats", recipe: "hoofbeats", minSec: 28, maxSec: 58, cooldownSec: 24, gain: 0.18, freqScale: 1.0, reverbSend: 0.46 },
      { id: "moss-drips", label: "Moss Drips", recipe: "drip", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.2, freqScale: 1.15, reverbSend: 0.5 },
      { id: "harp-harmonic", label: "Harp Harmonic", recipe: "harp-fifth", minSec: 110, maxSec: 230, cooldownSec: 85, gain: 0.14, freqScale: 1.0, reverbSend: 0.62, rare: true },
      { id: "pebble-eddy", label: "Pebble Eddy", recipe: "pebble-eddy", minSec: 85, maxSec: 185, cooldownSec: 65, gain: 0.15, freqScale: 1.05, reverbSend: 0.42, rare: true },
    ],
    vignette: {
      title: "Terraces of Imladris",
      modeName: "E Dorian",
      rootMidi: 64,
      scale: [0, 2, 3, 5, 7, 9, 10, 12],
      voice: "harp",
      tempoSec: 1.0,
      durationSec: 18,
      motif: [[0, 1.5], [4, 1], [5, 1.5], [4, 1], [2, 1.5], [3, 1.5], [2, 1], [0, 3], [4, 1.5], [0, 2.5]],
      droneIntervals: [-12, -5],
      reverbSend: 0.58,
    },
  },

  "rivendell-dark": {
    variantId: "rivendell-dark",
    realm: "rivendell",
    realmName: "Rivendell",
    mode: "dark",
    tagline: "Moonlit Elven arches, glowing lanterns, and silver mist",
    reverbProfile: "valley",
    bed: {
      label: "Nocturnal River Mist",
      noise: "pink",
      lowpassHz: 720,
      bandpassHz: 380,
      bandpassQ: 0.85,
      lfoHz: 0.05,
      lfoDepthHz: 60,
      gain: 0.28,
      reverbSend: 0.48,
    },
    sfx: [
      { id: "river-falls", label: "River Falls", recipe: "waterfall", minSec: 11, maxSec: 24, cooldownSec: 8, gain: 0.26, freqScale: 0.88, reverbSend: 0.52 },
      { id: "twilight-breeze", label: "Twilight Breeze", recipe: "wind-gust", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.24, freqScale: 0.9, reverbSend: 0.46 },
      { id: "lantern-chime", label: "Lantern Chime", recipe: "chime", minSec: 18, maxSec: 38, cooldownSec: 14, gain: 0.2, freqScale: 1.05, reverbSend: 0.58 },
      { id: "night-bird", label: "Night Bird", recipe: "owl", minSec: 22, maxSec: 46, cooldownSec: 18, gain: 0.2, freqScale: 1.25, reverbSend: 0.54 },
      { id: "foliage-rustle", label: "Foliage Rustle", recipe: "leaves", minSec: 13, maxSec: 28, cooldownSec: 9, gain: 0.2, freqScale: 0.92, reverbSend: 0.3 },
      { id: "courtyard-echo", label: "Courtyard Echo", recipe: "drip", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.18, freqScale: 0.85, reverbSend: 0.65 },
      { id: "distant-harp", label: "Distant Harp", recipe: "harp-fifth", minSec: 115, maxSec: 240, cooldownSec: 90, gain: 0.13, freqScale: 0.92, reverbSend: 0.66, rare: true },
      { id: "autumn-leaf-sway", label: "Autumn Leaf Sway", recipe: "grass-sway", minSec: 85, maxSec: 190, cooldownSec: 68, gain: 0.14, freqScale: 0.9, reverbSend: 0.36, rare: true },
    ],
    vignette: {
      title: "Evenstar Vespers",
      modeName: "B Minor",
      rootMidi: 59,
      scale: [0, 2, 3, 5, 7, 8, 10, 12],
      voice: "flute",
      tempoSec: 1.15,
      durationSec: 18,
      motif: [[0, 2], [2, 1], [3, 1.5], [4, 2], [3, 1.5], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.62,
    },
  },

  "minas-tirith-light": {
    variantId: "minas-tirith-light",
    realm: "minas-tirith",
    realmName: "Minas Tirith",
    mode: "light",
    tagline: "High white stone tiers swept by Pelennor mountain winds",
    reverbProfile: "citadel",
    bed: {
      label: "High Mountain Wind",
      noise: "pink",
      lowpassHz: 840,
      bandpassHz: 460,
      bandpassQ: 1.1,
      lfoHz: 0.075,
      lfoDepthHz: 110,
      gain: 0.3,
      reverbSend: 0.4,
    },
    sfx: [
      { id: "mountain-wind", label: "Mountain Wind", recipe: "wind-gust", minSec: 9, maxSec: 20, cooldownSec: 7, gain: 0.3, freqScale: 1.15, reverbSend: 0.42 },
      { id: "banners", label: "Fluttering Banners", recipe: "banner", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.24, freqScale: 1.0, reverbSend: 0.3 },
      { id: "eagle-cry", label: "Distant Eagle", recipe: "eagle", minSec: 24, maxSec: 50, cooldownSec: 20, gain: 0.2, freqScale: 1.0, reverbSend: 0.58 },
      { id: "courtyard-murmur", label: "Courtyard Murmur", recipe: "murmur", minSec: 15, maxSec: 32, cooldownSec: 11, gain: 0.18, freqScale: 1.0, reverbSend: 0.36 },
      { id: "limestone-arches", label: "Limestone Draft", recipe: "whistle", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.16, freqScale: 0.95, reverbSend: 0.48 },
      { id: "bronze-bell", label: "Bronze Citadel Bell", recipe: "bell", minSec: 30, maxSec: 62, cooldownSec: 26, gain: 0.22, freqScale: 0.92, reverbSend: 0.65 },
      { id: "banner-snap", label: "Banner Snap", recipe: "banner-snap", minSec: 85, maxSec: 185, cooldownSec: 65, gain: 0.15, freqScale: 1.0, reverbSend: 0.36, rare: true },
      { id: "watchman-bell", label: "Watchman Bell", recipe: "watch-bell", minSec: 115, maxSec: 240, cooldownSec: 90, gain: 0.14, freqScale: 1.0, reverbSend: 0.68, rare: true },
    ],
    vignette: {
      title: "The White Tree",
      modeName: "D Dorian",
      rootMidi: 62,
      scale: [0, 2, 3, 5, 7, 9, 10, 12],
      voice: "brass",
      tempoSec: 1.12,
      durationSec: 18,
      motif: [[0, 2], [4, 2], [5, 1.5], [4, 1.5], [2, 2], [3, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.6,
    },
  },

  "minas-tirith-dark": {
    variantId: "minas-tirith-dark",
    realm: "minas-tirith",
    realmName: "Minas Tirith",
    mode: "dark",
    tagline: "Torchlit battlements and the blazing watch-beacons of Gondor",
    reverbProfile: "citadel",
    bed: {
      label: "Battlement Night Wind",
      noise: "brown",
      lowpassHz: 520,
      bandpassHz: 230,
      bandpassQ: 1.2,
      lfoHz: 0.06,
      lfoDepthHz: 75,
      gain: 0.32,
      reverbSend: 0.45,
    },
    sfx: [
      { id: "night-wind", label: "Night Wind", recipe: "wind-gust", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.28, freqScale: 0.9, reverbSend: 0.45 },
      { id: "wall-torch", label: "Wall Torch", recipe: "torch", minSec: 8, maxSec: 18, cooldownSec: 6, gain: 0.24, freqScale: 1.0, reverbSend: 0.22 },
      { id: "beacon-roar", label: "Beacon Roar", recipe: "rumble", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.3, freqScale: 1.15, reverbSend: 0.42 },
      { id: "watchman-steps", label: "Watchman Footsteps", recipe: "footsteps", minSec: 20, maxSec: 42, cooldownSec: 16, gain: 0.2, freqScale: 1.0, reverbSend: 0.45 },
      { id: "night-banner", label: "Night Banner", recipe: "banner", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.22, freqScale: 0.88, reverbSend: 0.32 },
      { id: "signal-horn", label: "Distant Signal Horn", recipe: "horn", minSec: 34, maxSec: 70, cooldownSec: 30, gain: 0.22, freqScale: 1.0, reverbSend: 0.7 },
      { id: "stone-whistle", label: "Stonework Whistle", recipe: "stone-whistle", minSec: 90, maxSec: 195, cooldownSec: 70, gain: 0.13, freqScale: 0.94, reverbSend: 0.58, rare: true },
      { id: "watchman-bell", label: "Watchman Bell", recipe: "watch-bell", minSec: 120, maxSec: 240, cooldownSec: 95, gain: 0.14, freqScale: 0.88, reverbSend: 0.7, rare: true },
    ],
    vignette: {
      title: "Beacons of Gondor",
      modeName: "C Minor",
      rootMidi: 60,
      scale: [0, 2, 3, 5, 7, 8, 10, 12],
      voice: "cello",
      tempoSec: 1.2,
      durationSec: 18,
      motif: [[0, 2], [4, 1.5], [3, 1.5], [2, 2], [5, 1.5], [4, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.62,
    },
  },

  "lothlorien-light": {
    variantId: "lothlorien-light",
    realm: "lothlorien",
    realmName: "Lothlórien",
    mode: "light",
    tagline: "Sun-dappled golden mallorn canopy and the Mirror glade",
    reverbProfile: "valley",
    bed: {
      label: "Mallorn Canopy Air",
      noise: "pink",
      lowpassHz: 880,
      bandpassHz: 480,
      bandpassQ: 0.85,
      lfoHz: 0.065,
      lfoDepthHz: 85,
      gain: 0.24,
      reverbSend: 0.42,
    },
    sfx: [
      { id: "canopy-wind", label: "Mallorn Canopy Wind", recipe: "wind-gust", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.24, freqScale: 1.12, reverbSend: 0.42 },
      { id: "golden-leaves", label: "Golden Leaves", recipe: "leaves", minSec: 8, maxSec: 18, cooldownSec: 6, gain: 0.24, freqScale: 1.15, reverbSend: 0.32 },
      { id: "silver-stream", label: "Silver Stream", recipe: "brook", minSec: 11, maxSec: 24, cooldownSec: 8, gain: 0.22, freqScale: 1.12, reverbSend: 0.38 },
      { id: "forest-doves", label: "Woodland Doves", recipe: "owl", minSec: 18, maxSec: 38, cooldownSec: 14, gain: 0.18, freqScale: 1.35, reverbSend: 0.45 },
      { id: "mirror-shimmer", label: "Mirror Shimmer", recipe: "shimmer", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.2, freqScale: 1.0, reverbSend: 0.65 },
      { id: "trunk-creak", label: "Mallorn Trunk Creak", recipe: "creak", minSec: 24, maxSec: 50, cooldownSec: 18, gain: 0.16, freqScale: 0.82, reverbSend: 0.35 },
      { id: "crystal-chime", label: "Crystal Chime", recipe: "crystal-chime", minSec: 105, maxSec: 225, cooldownSec: 80, gain: 0.13, freqScale: 1.05, reverbSend: 0.68, rare: true },
      { id: "mallorn-bough", label: "Mallorn Bough", recipe: "creak", minSec: 95, maxSec: 205, cooldownSec: 75, gain: 0.12, freqScale: 1.12, reverbSend: 0.42, rare: true },
    ],
    vignette: {
      title: "Leaves of Caras Galadhon",
      modeName: "F# Lydian",
      rootMidi: 66,
      scale: [0, 2, 4, 6, 7, 9, 11, 12],
      voice: "bells",
      tempoSec: 1.1,
      durationSec: 18,
      motif: [[0, 1.5], [2, 1.5], [3, 1.5], [4, 2], [6, 1.5], [4, 1.5], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.68,
    },
  },

  "lothlorien-dark": {
    variantId: "lothlorien-dark",
    realm: "lothlorien",
    realmName: "Lothlórien",
    mode: "dark",
    tagline: "Starlit flets high in the silver-lit Golden Wood",
    reverbProfile: "valley",
    bed: {
      label: "Starlit Forest Air",
      noise: "pink",
      lowpassHz: 620,
      bandpassHz: 320,
      bandpassQ: 0.95,
      lfoHz: 0.048,
      lfoDepthHz: 55,
      gain: 0.22,
      reverbSend: 0.52,
    },
    sfx: [
      { id: "mirror-ripple", label: "Mirror Ripple", recipe: "drip", minSec: 11, maxSec: 24, cooldownSec: 8, gain: 0.2, freqScale: 1.25, reverbSend: 0.62 },
      { id: "distant-chime", label: "Distant Elven Chime", recipe: "chime", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.2, freqScale: 1.18, reverbSend: 0.68 },
      { id: "nocturnal-breeze", label: "Nocturnal Breeze", recipe: "wind-gust", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.22, freqScale: 0.92, reverbSend: 0.45 },
      { id: "owl-hush", label: "Owl Hush", recipe: "owl", minSec: 24, maxSec: 50, cooldownSec: 20, gain: 0.18, freqScale: 1.05, reverbSend: 0.55 },
      { id: "starlit-swell", label: "Starlit Swell", recipe: "shimmer", minSec: 20, maxSec: 42, cooldownSec: 16, gain: 0.2, freqScale: 0.88, reverbSend: 0.7 },
      { id: "silver-leaves", label: "Silver Leaves", recipe: "leaves", minSec: 14, maxSec: 30, cooldownSec: 10, gain: 0.18, freqScale: 1.0, reverbSend: 0.36 },
      { id: "crystal-harmonic", label: "Crystal Harmonic", recipe: "crystal-chime", minSec: 110, maxSec: 235, cooldownSec: 85, gain: 0.12, freqScale: 0.94, reverbSend: 0.72, rare: true },
      { id: "elven-harp-fifth", label: "Elven Harp Fifth", recipe: "harp-fifth", minSec: 120, maxSec: 240, cooldownSec: 95, gain: 0.12, freqScale: 1.06, reverbSend: 0.72, rare: true },
    ],
    vignette: {
      title: "Mirror of Galadriel",
      modeName: "D Lydian",
      rootMidi: 62,
      scale: [0, 2, 4, 6, 7, 9, 11, 12],
      voice: "bells",
      tempoSec: 1.22,
      durationSec: 19,
      motif: [[0, 2], [3, 1.5], [4, 2], [6, 1.5], [4, 1.5], [3, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.72,
    },
  },

  "moria-dark": {
    variantId: "moria-dark",
    realm: "moria",
    realmName: "Mines of Moria",
    mode: "dark",
    tagline: "Vast echoing Dwarven halls of Khazad-dûm far beneath the peaks",
    reverbProfile: "cavern",
    bed: {
      label: "Abyssal Cavern Draft",
      noise: "brown",
      lowpassHz: 290,
      bandpassHz: 95,
      bandpassQ: 1.6,
      lfoHz: 0.035,
      lfoDepthHz: 35,
      gain: 0.38,
      reverbSend: 0.72,
    },
    sfx: [
      { id: "cavern-draft", label: "Cavern Draft", recipe: "wind-gust", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.28, freqScale: 0.65, reverbSend: 0.72 },
      { id: "echoing-drips", label: "Echoing Drips", recipe: "drip", minSec: 7, maxSec: 16, cooldownSec: 5, gain: 0.28, freqScale: 0.95, reverbSend: 0.8 },
      { id: "pebble-rattle", label: "Pebble Rattle", recipe: "pebble", minSec: 18, maxSec: 38, cooldownSec: 14, gain: 0.22, freqScale: 1.0, reverbSend: 0.68 },
      { id: "abyssal-rumble", label: "Abyssal Rumble", recipe: "rumble", minSec: 20, maxSec: 44, cooldownSec: 16, gain: 0.36, freqScale: 0.7, reverbSend: 0.75 },
      { id: "stone-settling", label: "Stone Settling", recipe: "creak", minSec: 22, maxSec: 48, cooldownSec: 18, gain: 0.22, freqScale: 0.62, reverbSend: 0.7 },
      { id: "deep-drums", label: "Drums in the Deep", recipe: "drum", minSec: 36, maxSec: 75, cooldownSec: 32, gain: 0.28, freqScale: 0.85, reverbSend: 0.82 },
      { id: "stair-pebbles", label: "Stair Pebbles", recipe: "pebble-skitter", minSec: 95, maxSec: 210, cooldownSec: 75, gain: 0.14, freqScale: 0.95, reverbSend: 0.74, rare: true },
      { id: "subterranean-groan", label: "Deep Earth Groan", recipe: "sub-groan", minSec: 115, maxSec: 240, cooldownSec: 90, gain: 0.18, freqScale: 0.85, reverbSend: 0.78, rare: true },
    ],
    vignette: {
      title: "Halls of Khazad-dûm",
      modeName: "A Phrygian",
      rootMidi: 57,
      scale: [0, 1, 3, 5, 7, 8, 10, 12],
      voice: "cello",
      tempoSec: 1.32,
      durationSec: 19,
      motif: [[0, 2], [1, 1.5], [0, 2], [4, 2], [3, 1.5], [1, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.78,
    },
  },

  "grey-havens-light": {
    variantId: "grey-havens-light",
    realm: "grey-havens",
    realmName: "The Grey Havens",
    mode: "light",
    tagline: "Sunlit Elven harbour looking west toward the Sundering Seas",
    reverbProfile: "citadel",
    bed: {
      label: "Harbour Sea Wash",
      noise: "pink",
      lowpassHz: 760,
      bandpassHz: 340,
      bandpassQ: 0.8,
      lfoHz: 0.11,
      lfoDepthHz: 140,
      gain: 0.32,
      reverbSend: 0.34,
    },
    sfx: [
      { id: "harbour-waves", label: "Harbour Waves", recipe: "wave", minSec: 8, maxSec: 16, cooldownSec: 6, gain: 0.32, freqScale: 1.0, reverbSend: 0.36 },
      { id: "seagulls", label: "Distant Seagulls", recipe: "seagull", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.18, freqScale: 1.0, reverbSend: 0.45 },
      { id: "rigging-breeze", label: "Rigging Breeze", recipe: "whistle", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.18, freqScale: 1.1, reverbSend: 0.34 },
      { id: "hull-creak", label: "Timber Hull Creak", recipe: "creak", minSec: 15, maxSec: 32, cooldownSec: 11, gain: 0.22, freqScale: 0.85, reverbSend: 0.24 },
      { id: "sail-snap", label: "Canvas Sail Snap", recipe: "sail-snap", minSec: 18, maxSec: 38, cooldownSec: 14, gain: 0.22, freqScale: 1.0, reverbSend: 0.28 },
      { id: "shingle-tide", label: "Shingle Tide", recipe: "wave", minSec: 11, maxSec: 22, cooldownSec: 8, gain: 0.24, freqScale: 1.25, reverbSend: 0.3 },
      { id: "moored-rigging", label: "Moored Rigging", recipe: "rigging-creak", minSec: 90, maxSec: 195, cooldownSec: 70, gain: 0.14, freqScale: 1.0, reverbSend: 0.34, rare: true },
      { id: "dock-slap", label: "Dock Water-Slap", recipe: "dock-slap", minSec: 85, maxSec: 185, cooldownSec: 65, gain: 0.15, freqScale: 1.0, reverbSend: 0.38, rare: true },
    ],
    vignette: {
      title: "White Shores Westward",
      modeName: "G Major / E Minor",
      rootMidi: 67,
      scale: [0, 2, 4, 5, 7, 9, 11, 12],
      voice: "flute",
      tempoSec: 1.08,
      durationSec: 18,
      motif: [[0, 2], [2, 1.5], [4, 2], [2, 1.5], [0, 1.5], [-3, 2], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.54,
    },
  },

  "grey-havens-dark": {
    variantId: "grey-havens-dark",
    realm: "grey-havens",
    realmName: "The Grey Havens",
    mode: "dark",
    tagline: "Moonlit silver mist, gentle tide, and swan-ships at anchor",
    reverbProfile: "citadel",
    bed: {
      label: "Moonlit Ocean Wash",
      noise: "brown",
      lowpassHz: 560,
      bandpassHz: 240,
      bandpassQ: 0.85,
      lfoHz: 0.09,
      lfoDepthHz: 110,
      gain: 0.32,
      reverbSend: 0.42,
    },
    sfx: [
      { id: "moonlit-tide", label: "Moonlit Tide", recipe: "wave", minSec: 9, maxSec: 18, cooldownSec: 7, gain: 0.3, freqScale: 0.85, reverbSend: 0.44 },
      { id: "mist-breeze", label: "Mist Breeze", recipe: "wind-gust", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.22, freqScale: 0.85, reverbSend: 0.42 },
      { id: "swan-lapping", label: "Swan-Ship Lapping", recipe: "brook", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.2, freqScale: 0.78, reverbSend: 0.36 },
      { id: "harbour-bell", label: "Distant Harbour Bell", recipe: "bell", minSec: 28, maxSec: 58, cooldownSec: 24, gain: 0.2, freqScale: 0.82, reverbSend: 0.65 },
      { id: "rigging-creak", label: "Rigging Creak", recipe: "creak", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.2, freqScale: 0.9, reverbSend: 0.28 },
      { id: "ocean-wash", label: "Deep Ocean Wash", recipe: "wave", minSec: 14, maxSec: 28, cooldownSec: 10, gain: 0.26, freqScale: 0.72, durationScale: 1.3, reverbSend: 0.48 },
      { id: "moored-rigging", label: "Moored Rigging", recipe: "rigging-creak", minSec: 95, maxSec: 205, cooldownSec: 75, gain: 0.13, freqScale: 0.9, reverbSend: 0.38, rare: true },
      { id: "dock-slap", label: "Dock Water-Slap", recipe: "dock-slap", minSec: 85, maxSec: 190, cooldownSec: 68, gain: 0.14, freqScale: 0.88, reverbSend: 0.42, rare: true },
    ],
    vignette: {
      title: "The Last Ship West",
      modeName: "E Minor",
      rootMidi: 64,
      scale: [0, 2, 3, 5, 7, 8, 10, 12],
      voice: "cello",
      tempoSec: 1.24,
      durationSec: 19,
      motif: [[0, 2], [2, 1.5], [3, 2], [4, 2], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.6,
    },
  },

  "isengard-light": {
    variantId: "isengard-light",
    realm: "isengard",
    realmName: "Isengard",
    mode: "light",
    tagline: "Walled ring of Nan Curunír in its green, sunlit orchard days",
    reverbProfile: "valley",
    bed: {
      label: "Ring Garden Breeze",
      noise: "pink",
      lowpassHz: 740,
      bandpassHz: 390,
      bandpassQ: 0.95,
      lfoHz: 0.068,
      lfoDepthHz: 80,
      gain: 0.25,
      reverbSend: 0.3,
    },
    sfx: [
      { id: "garden-breeze", label: "Garden Breeze", recipe: "wind-gust", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.26, freqScale: 1.05, reverbSend: 0.3 },
      { id: "stone-stream", label: "Stone Channel Stream", recipe: "brook", minSec: 10, maxSec: 22, cooldownSec: 8, gain: 0.24, freqScale: 1.05, reverbSend: 0.32 },
      { id: "meadow-birds", label: "Orchard Birds", recipe: "songbird", minSec: 11, maxSec: 24, cooldownSec: 8, gain: 0.2, freqScale: 1.0, reverbSend: 0.32 },
      { id: "warm-insects", label: "Warm Insects", recipe: "crickets", minSec: 14, maxSec: 30, cooldownSec: 10, gain: 0.14, freqScale: 1.15, reverbSend: 0.2 },
      { id: "orthanc-wind", label: "Orthanc Spire Wind", recipe: "whistle", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.18, freqScale: 0.88, reverbSend: 0.48 },
      { id: "courtyard-stillness", label: "Courtyard Leaves", recipe: "leaves", minSec: 13, maxSec: 28, cooldownSec: 9, gain: 0.2, freqScale: 0.96, reverbSend: 0.28 },
      { id: "parchment-turn", label: "Parchment Turn", recipe: "page-turn", minSec: 95, maxSec: 205, cooldownSec: 75, gain: 0.14, freqScale: 0.96, reverbSend: 0.24, rare: true },
      { id: "garden-grass-sway", label: "Orchard Grass", recipe: "grass-sway", minSec: 85, maxSec: 185, cooldownSec: 65, gain: 0.14, freqScale: 1.04, reverbSend: 0.3, rare: true },
    ],
    vignette: {
      title: "Orchards of Nan Curunír",
      modeName: "A Dorian",
      rootMidi: 57,
      scale: [0, 2, 3, 5, 7, 9, 10, 12],
      voice: "harp",
      tempoSec: 1.05,
      durationSec: 17,
      motif: [[0, 1.5], [2, 1], [3, 1.5], [5, 1.5], [4, 1.5], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.45,
    },
  },

  "isengard-dark": {
    variantId: "isengard-dark",
    realm: "isengard",
    realmName: "Isengard",
    mode: "dark",
    tagline: "Smoldering subterranean caverns and iron foundries beneath Orthanc",
    reverbProfile: "cavern",
    bed: {
      label: "Foundry Pit Draft",
      noise: "brown",
      lowpassHz: 360,
      bandpassHz: 130,
      bandpassQ: 1.35,
      lfoHz: 0.055,
      lfoDepthHz: 50,
      gain: 0.38,
      reverbSend: 0.48,
    },
    sfx: [
      { id: "foundry-bellows", label: "Foundry Bellows", recipe: "bellows", minSec: 11, maxSec: 24, cooldownSec: 8, gain: 0.32, freqScale: 0.9, reverbSend: 0.42 },
      { id: "underground-anvil", label: "Underground Anvil", recipe: "anvil", minSec: 14, maxSec: 30, cooldownSec: 10, gain: 0.24, freqScale: 1.0, reverbSend: 0.62 },
      { id: "ember-sparks", label: "Ember Sparks", recipe: "crackle", minSec: 9, maxSec: 20, cooldownSec: 6, gain: 0.24, freqScale: 1.15, reverbSend: 0.24 },
      { id: "crebain-caws", label: "Distant Crebain", recipe: "crow", minSec: 22, maxSec: 46, cooldownSec: 18, gain: 0.2, freqScale: 1.0, reverbSend: 0.52 },
      { id: "timber-groan", label: "Timber Groan", recipe: "creak", minSec: 16, maxSec: 34, cooldownSec: 12, gain: 0.24, freqScale: 0.72, reverbSend: 0.45 },
      { id: "smoky-wind", label: "Smoky Pit Wind", recipe: "wind-gust", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.28, freqScale: 0.8, reverbSend: 0.44 },
      { id: "anvil-double-strike", label: "Anvil Double-Strike", recipe: "anvil-strike", minSec: 105, maxSec: 225, cooldownSec: 80, gain: 0.14, freqScale: 0.94, reverbSend: 0.65, rare: true },
      { id: "quench-hiss", label: "Iron Quench Hiss", recipe: "quench-hiss", minSec: 95, maxSec: 210, cooldownSec: 75, gain: 0.15, freqScale: 0.95, reverbSend: 0.42, rare: true },
    ],
    vignette: {
      title: "The Caverns of Orthanc",
      modeName: "D Locrian",
      rootMidi: 50,
      scale: [0, 1, 3, 5, 6, 8, 10, 12],
      voice: "brass",
      tempoSec: 1.28,
      durationSec: 18,
      motif: [[0, 2], [1, 1.5], [4, 2], [3, 1.5], [1, 1.5], [0, 3]],
      droneIntervals: [-12, -6],
      reverbSend: 0.64,
    },
  },

  "edoras-light": {
    variantId: "edoras-light",
    realm: "edoras",
    realmName: "Edoras",
    mode: "light",
    tagline: "Wind-swept golden hill-fort of Meduseld above the plains of Rohan",
    reverbProfile: "valley",
    bed: {
      label: "Sweeping Plains Wind",
      noise: "pink",
      lowpassHz: 820,
      bandpassHz: 430,
      bandpassQ: 0.95,
      lfoHz: 0.075,
      lfoDepthHz: 110,
      gain: 0.28,
      reverbSend: 0.34,
    },
    sfx: [
      { id: "plains-wind", label: "Plains Wind", recipe: "wind-gust", minSec: 9, maxSec: 20, cooldownSec: 7, gain: 0.28, freqScale: 1.08, reverbSend: 0.38 },
      { id: "banner-snap", label: "Banner Cloth Snap", recipe: "banner-snap", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.22, freqScale: 1.0, reverbSend: 0.32 },
      { id: "distant-hoofbeats", label: "Distant Hoofbeats", recipe: "hoofbeats", minSec: 22, maxSec: 46, cooldownSec: 18, gain: 0.18, freqScale: 0.95, reverbSend: 0.42 },
      { id: "meadow-grass", label: "Meadow Grass Sway", recipe: "grass-sway", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.22, freqScale: 1.02, reverbSend: 0.28 },
      { id: "plains-hawk", label: "Distant Hawk", recipe: "eagle", minSec: 24, maxSec: 52, cooldownSec: 20, gain: 0.18, freqScale: 1.08, reverbSend: 0.54 },
      { id: "hall-timber", label: "Timber Hall Creak", recipe: "creak", minSec: 18, maxSec: 38, cooldownSec: 14, gain: 0.18, freqScale: 0.9, reverbSend: 0.26 },
      { id: "horse-whinny", label: "Distant Horse Whinny", recipe: "horse-whinny", minSec: 105, maxSec: 225, cooldownSec: 80, gain: 0.14, freqScale: 1.0, reverbSend: 0.48, rare: true },
      { id: "war-horn", label: "Distant War-Horn", recipe: "horn", minSec: 115, maxSec: 240, cooldownSec: 90, gain: 0.15, freqScale: 1.05, reverbSend: 0.64, rare: true },
    ],
    vignette: {
      title: "Golden Hall of Meduseld",
      modeName: "D Dorian",
      rootMidi: 62,
      scale: [0, 2, 3, 5, 7, 9, 10, 12],
      voice: "cello",
      tempoSec: 1.05,
      durationSec: 18,
      motif: [[0, 2], [2, 1.5], [4, 2], [5, 1.5], [4, 1.5], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.5,
    },
  },

  "edoras-dark": {
    variantId: "edoras-dark",
    realm: "edoras",
    realmName: "Edoras",
    mode: "dark",
    tagline: "Starlit watchfires and warm timber hearth atop the windswept hill",
    reverbProfile: "valley",
    bed: {
      label: "Alpine Night Wind",
      noise: "brown",
      lowpassHz: 490,
      bandpassHz: 220,
      bandpassQ: 1.1,
      lfoHz: 0.055,
      lfoDepthHz: 70,
      gain: 0.28,
      reverbSend: 0.38,
    },
    sfx: [
      { id: "alpine-wind", label: "Alpine Night Wind", recipe: "wind-gust", minSec: 10, maxSec: 22, cooldownSec: 7, gain: 0.26, freqScale: 0.86, reverbSend: 0.42 },
      { id: "gate-brazier", label: "Gate Brazier", recipe: "fire-crackle", minSec: 8, maxSec: 18, cooldownSec: 6, gain: 0.24, freqScale: 0.96, reverbSend: 0.24 },
      { id: "night-banner", label: "Distant Banner Flutter", recipe: "banner-snap", minSec: 14, maxSec: 30, cooldownSec: 10, gain: 0.18, freqScale: 0.88, reverbSend: 0.36 },
      { id: "timber-creak", label: "Timber Hall Creak", recipe: "creak", minSec: 18, maxSec: 38, cooldownSec: 14, gain: 0.18, freqScale: 0.85, reverbSend: 0.28 },
      { id: "night-owl", label: "Distant Owl", recipe: "owl", minSec: 24, maxSec: 50, cooldownSec: 20, gain: 0.18, freqScale: 0.95, reverbSend: 0.52 },
      { id: "soft-grass", label: "Soft Grass Sway", recipe: "grass-sway", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.18, freqScale: 0.92, reverbSend: 0.32 },
      { id: "hardanger-drone", label: "Hardanger Harmonic", recipe: "hardanger-bow", minSec: 110, maxSec: 230, cooldownSec: 85, gain: 0.14, freqScale: 1.0, reverbSend: 0.58, rare: true },
      { id: "watchman-horn", label: "Watchman Horn", recipe: "horn", minSec: 120, maxSec: 240, cooldownSec: 95, gain: 0.14, freqScale: 0.92, reverbSend: 0.68, rare: true },
    ],
    vignette: {
      title: "Watchfires of the Riddermark",
      modeName: "D Minor",
      rootMidi: 62,
      scale: [0, 2, 3, 5, 7, 8, 10, 12],
      voice: "cello",
      tempoSec: 1.18,
      durationSec: 18,
      motif: [[0, 2], [2, 1.5], [3, 2], [4, 1.5], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.56,
    },
  },

  "argonath-light": {
    variantId: "argonath-light",
    realm: "argonath",
    realmName: "The Argonath",
    mode: "light",
    tagline: "Towering stone Kings guarding the sunlit river gorge of the Anduin",
    reverbProfile: "citadel",
    bed: {
      label: "Anduin Gorge Current",
      noise: "pink",
      lowpassHz: 840,
      bandpassHz: 390,
      bandpassQ: 0.85,
      lfoHz: 0.085,
      lfoDepthHz: 115,
      gain: 0.32,
      reverbSend: 0.48,
    },
    sfx: [
      { id: "canyon-wash", label: "River Canyon Wash", recipe: "wave", minSec: 9, maxSec: 18, cooldownSec: 7, gain: 0.3, freqScale: 1.05, reverbSend: 0.5 },
      { id: "cliff-water-slap", label: "Cliff Water-Slap", recipe: "dock-slap", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.22, freqScale: 0.96, reverbSend: 0.54 },
      { id: "gorge-wind", label: "High Gorge Wind", recipe: "wind-gust", minSec: 11, maxSec: 24, cooldownSec: 8, gain: 0.26, freqScale: 1.04, reverbSend: 0.52 },
      { id: "canyon-eagle", label: "Canyon Eagle", recipe: "eagle", minSec: 24, maxSec: 52, cooldownSec: 20, gain: 0.18, freqScale: 0.96, reverbSend: 0.64 },
      { id: "river-eddy", label: "Pebble Eddy", recipe: "pebble-eddy", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.2, freqScale: 1.0, reverbSend: 0.46 },
      { id: "canoe-paddle", label: "Canoe Paddle Dip", recipe: "paddle-dip", minSec: 14, maxSec: 30, cooldownSec: 10, gain: 0.2, freqScale: 1.0, reverbSend: 0.42 },
      { id: "cliff-pebbles", label: "Cliff Pebble Skitter", recipe: "pebble-skitter", minSec: 95, maxSec: 210, cooldownSec: 75, gain: 0.14, freqScale: 0.94, reverbSend: 0.66, rare: true },
      { id: "canyon-whistle", label: "Canyon Wind-Whistle", recipe: "stone-whistle", minSec: 110, maxSec: 230, cooldownSec: 85, gain: 0.13, freqScale: 0.92, reverbSend: 0.64, rare: true },
    ],
    vignette: {
      title: "Pillars of the Kings",
      modeName: "C Dorian",
      rootMidi: 60,
      scale: [0, 2, 3, 5, 7, 9, 10, 12],
      voice: "brass",
      tempoSec: 1.22,
      durationSec: 18,
      motif: [[0, 2], [4, 2], [5, 1.5], [4, 1.5], [3, 2], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.66,
    },
  },

  "argonath-dark": {
    variantId: "argonath-dark",
    realm: "argonath",
    realmName: "The Argonath",
    mode: "dark",
    tagline: "Moonlit river narrows gliding beneath silent colossal stone sentinels",
    reverbProfile: "cavern",
    bed: {
      label: "Nocturnal River Current",
      noise: "brown",
      lowpassHz: 520,
      bandpassHz: 210,
      bandpassQ: 0.95,
      lfoHz: 0.065,
      lfoDepthHz: 85,
      gain: 0.34,
      reverbSend: 0.58,
    },
    sfx: [
      { id: "deep-current", label: "Deep River Current", recipe: "wave", minSec: 10, maxSec: 20, cooldownSec: 7, gain: 0.3, freqScale: 0.82, reverbSend: 0.58 },
      { id: "echoing-cliff-slap", label: "Echoing Cliff Slap", recipe: "dock-slap", minSec: 12, maxSec: 26, cooldownSec: 9, gain: 0.22, freqScale: 0.86, reverbSend: 0.64 },
      { id: "hollow-breeze", label: "Hollow Canyon Breeze", recipe: "wind-gust", minSec: 13, maxSec: 28, cooldownSec: 9, gain: 0.24, freqScale: 0.8, reverbSend: 0.58 },
      { id: "gorge-owl", label: "Faint Gorge Owl", recipe: "owl", minSec: 26, maxSec: 54, cooldownSec: 22, gain: 0.16, freqScale: 0.9, reverbSend: 0.64 },
      { id: "night-paddle", label: "Canoe Paddle Dip", recipe: "paddle-dip", minSec: 15, maxSec: 32, cooldownSec: 11, gain: 0.18, freqScale: 0.92, reverbSend: 0.5 },
      { id: "stone-pebble", label: "Distant Stone Pebble", recipe: "pebble-skitter", minSec: 22, maxSec: 46, cooldownSec: 18, gain: 0.16, freqScale: 0.88, reverbSend: 0.68 },
      { id: "stone-gorge-groan", label: "Stone-Gorge Groan", recipe: "sub-groan", minSec: 115, maxSec: 240, cooldownSec: 90, gain: 0.17, freqScale: 0.86, reverbSend: 0.74, rare: true },
      { id: "solemn-horn-echo", label: "Solemn Brass Echo", recipe: "horn", minSec: 120, maxSec: 240, cooldownSec: 95, gain: 0.14, freqScale: 0.82, reverbSend: 0.76, rare: true },
    ],
    vignette: {
      title: "Moonlit Anduin Gorge",
      modeName: "C Minor",
      rootMidi: 60,
      scale: [0, 2, 3, 5, 7, 8, 10, 12],
      voice: "cello",
      tempoSec: 1.28,
      durationSec: 19,
      motif: [[0, 2], [3, 1.5], [4, 2], [3, 1.5], [2, 1.5], [0, 3]],
      droneIntervals: [-12, -5],
      reverbSend: 0.72,
    },
  },
};
