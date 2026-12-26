import {
  SOUNDSCAPES,
  type ReverbProfile,
  type SfxRecipe,
  type SfxSpec,
  type SoundscapeSpec,
  type VariantId,
  type VignetteSpec,
} from "./soundscapes";

export interface MixerSettings {
  masterVolume: number;
  bedVolume: number;
  sfxVolume: number;
  vignetteVolume: number;
  vignettesEnabled: boolean;
  vignetteIntervalMin: number;
  vignetteIntervalMax: number;
  muted: boolean;
}

export interface VariantOverrides {
  bed?: string;
  vignette?: string;
  vignettes?: string[];
  sfx?: Record<string, string>;
}

export type OverridesMap = Record<string, VariantOverrides>;

export interface AudioClipData {
  clipPath: string;
  mimeType: string;
  byteLength: number;
  base64: string;
}

export interface EngineCallbacks {
  onSfxFired?: (soundId: string, durationMs: number) => void;
  onVignetteState?: (playing: boolean, title?: string) => void;
  onRunningChanged?: (running: boolean) => void;
  loadOverrideClip?: (clipPath: string) => Promise<AudioClipData | null>;
}

interface ActiveBed {
  gainNode: GainNode;
  targetGain: number;
  stop: () => void;
}

interface ToneFilterOpts {
  type: BiquadFilterType;
  freqStart: number;
  freqEnd?: number;
  q?: number;
}

const DECODED_CACHE_MAX = 8;

const MOVING_SFX_RECIPES = new Set<SfxRecipe>([
  "eagle",
  "seagull",
  "wind-gust",
  "cart",
  "hoofbeats",
  "wave",
]);

const REVERB_PROFILES: Record<
  ReverbProfile,
  {
    durationSec: number;
    decay: number;
    preDelaySec: number;
    hfStart: number;
    hfEnd: number;
    gain: number;
  }
> = {
  intimate: {
    durationSec: 0.85,
    decay: 3.1,
    preDelaySec: 0.005,
    hfStart: 0.72,
    hfEnd: 0.14,
    gain: 0.44,
  },
  valley: {
    durationSec: 2.0,
    decay: 2.5,
    preDelaySec: 0.014,
    hfStart: 0.85,
    hfEnd: 0.22,
    gain: 0.45,
  },
  citadel: {
    durationSec: 3.2,
    decay: 2.3,
    preDelaySec: 0.022,
    hfStart: 0.88,
    hfEnd: 0.18,
    gain: 0.44,
  },
  cavern: {
    durationSec: 4.8,
    decay: 2.0,
    preDelaySec: 0.035,
    hfStart: 0.78,
    hfEnd: 0.08,
    gain: 0.46,
  },
};

function randRange(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function holdParam(param: AudioParam, now: number, fallbackValue?: number): number {
  const anyParam = param as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  try {
    if (typeof anyParam.cancelAndHoldAtTime === "function") {
      anyParam.cancelAndHoldAtTime(now);
      return param.value;
    }
  } catch {
    // fallback below
  }
  try {
    param.cancelScheduledValues(now);
    const val = fallbackValue !== undefined ? fallbackValue : param.value;
    param.setValueAtTime(val, now);
    return val;
  } catch {
    return fallbackValue !== undefined ? fallbackValue : param.value;
  }
}

export class MiddleEarthAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;

  // Dry buses
  private bedBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private sfxDuckGain: GainNode | null = null;
  private vignetteBus: GainNode | null = null;

  // Post-fader reverb routing
  private bedReverbSend: GainNode | null = null;
  private sfxWetBus: GainNode | null = null;
  private sfxWetDuckGain: GainNode | null = null;
  private vignetteReverbSend: GainNode | null = null;
  private reverbInput: GainNode | null = null;
  private reverbFilter: BiquadFilterNode | null = null;
  private reverbReturn: GainNode | null = null;
  private activeConvolver: { node: ConvolverNode; outGain: GainNode } | null = null;
  private currentReverbProfile: ReverbProfile | null = null;
  private reverbIRs = new Map<ReverbProfile, AudioBuffer>();

  // Per-variant transient SFX sub-buses (for clean realm crossfades)
  private variantSfxDry: GainNode | null = null;
  private variantSfxWet: GainNode | null = null;

  private pinkBuffer: AudioBuffer | null = null;
  private brownBuffer: AudioBuffer | null = null;
  private whiteBuffer: AudioBuffer | null = null;
  private decodedCache = new Map<string, AudioBuffer>();
  private loadingClips = new Map<string, Promise<AudioBuffer | null>>();

  private running = false;
  private startingPromise: Promise<void> | null = null;
  private dimmed = false;
  private currentVariant: VariantId = "shire-dark";
  private activeBed: ActiveBed | null = null;

  // Unified stochastic SFX scheduler state
  private sfxSchedulerTimer: number | null = null;
  private sfxSchedulerGen = 0;
  private lastSfxFiredAt = new Map<string, number>();
  private lastSfxId: string | null = null;
  private densityPhase = Math.random() * Math.PI * 2;
  private activeSfxCount = 0;

  // Vignette scheduling & anti-repeat state
  private vignetteTimer: number | null = null;
  private vignetteGen = 0;
  private vignettePlaying = false;
  private vignetteStopFn: (() => void) | null = null;
  private vignetteLastTriggerMs = 0;
  private vignetteTargetDelayMs: number | null = null;
  private lastVignetteClipByVariant = new Map<string, string>();

  // Suspend-on-mute & lifecycle
  private muteSuspendTimer: number | null = null;
  private visibilityHandler: (() => void) | null = null;

  private overrides: OverridesMap = {};
  private settings: MixerSettings = {
    masterVolume: 0.25,
    bedVolume: 0.65,
    sfxVolume: 0.75,
    vignetteVolume: 0.6,
    vignettesEnabled: true,
    vignetteIntervalMin: 4.0,
    vignetteIntervalMax: 8.0,
    muted: false,
  };

  private callbacks: EngineCallbacks;

  constructor(callbacks: EngineCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public isDimmed(): boolean {
    return this.dimmed;
  }

  public isVignettePlaying(): boolean {
    return this.vignettePlaying;
  }

  public getCurrentVariant(): VariantId {
    return this.currentVariant;
  }

  public setOverrides(overrides: OverridesMap): void {
    this.overrides = overrides || {};
  }

  public setDimmed(dimmed: boolean): void {
    if (this.dimmed === dimmed) return;
    this.dimmed = dimmed;
    this.applyGains();
  }

  public updateSettings(next: Partial<MixerSettings>): void {
    const prevVigEnabled = this.settings.vignettesEnabled;
    const prevMuted = this.settings.muted;
    const prevMin = this.settings.vignetteIntervalMin;
    const prevMax = this.settings.vignetteIntervalMax;

    this.settings = { ...this.settings, ...next };
    this.applyGains();

    if (this.running) {
      // Handle mute suspend / unmute resume
      if (this.settings.muted && !prevMuted) {
        this.clearSfxScheduler();
        this.clearVignetteTimer();
        this.scheduleMuteSuspend();
      } else if (!this.settings.muted && prevMuted) {
        this.cancelMuteSuspend();
        if (this.ctx) {
          void this.ctx.resume().catch(() => {});
        }
        this.startSfxScheduler(this.currentVariant, false);
        if (this.settings.vignettesEnabled) {
          this.scheduleNextVignette(true);
        }
      }

      if (!this.settings.muted) {
        if (this.settings.vignettesEnabled && !prevVigEnabled) {
          this.scheduleNextVignette(true);
        } else if (!this.settings.vignettesEnabled && prevVigEnabled) {
          this.clearVignetteTimer();
        } else if (
          this.settings.vignettesEnabled &&
          (this.settings.vignetteIntervalMin !== prevMin ||
            this.settings.vignetteIntervalMax !== prevMax)
        ) {
          // Reschedule with new cadence while preserving elapsed time
          this.vignetteTargetDelayMs = null;
          this.scheduleNextVignette(true);
        }
      }
    }
  }

  public async start(variantId?: VariantId): Promise<void> {
    if (variantId) {
      this.currentVariant = variantId;
    }
    if (this.startingPromise) {
      await this.startingPromise;
      if (variantId && this.running && this.currentVariant !== variantId) {
        await this.setVariant(variantId);
      }
      return;
    }

    const run = async () => {
      this.ensureContext();
      if (!this.ctx) return;

      this.cancelMuteSuspend();
      if (this.ctx.state === "suspended") {
        await this.ctx.resume();
      }

      if (!this.running) {
        this.running = true;
        this.vignetteLastTriggerMs = Date.now();
        this.vignetteTargetDelayMs = null;
        this.callbacks.onRunningChanged?.(true);
        this.applyGains();
        this.ensureVariantSfxBuses();
        await this.startBedForVariant(this.currentVariant, 2.5);
        if (!this.running) return;
        if (!this.settings.muted) {
          this.startSfxScheduler(this.currentVariant, true);
          this.scheduleNextVignette(false);
        } else {
          this.scheduleMuteSuspend();
        }
      } else if (variantId) {
        await this.setVariant(variantId);
      }
    };

    this.startingPromise = run();
    try {
      await this.startingPromise;
    } finally {
      this.startingPromise = null;
    }
  }

  public stop(): void {
    if (!this.running) return;
    this.running = false;
    this.cancelMuteSuspend();
    this.clearSfxScheduler();
    this.clearVignetteTimer();
    this.stopVignette();
    this.fadeOutVariantSfxBuses(0.8);
    this.fadeOutBed(0.8);
    this.callbacks.onRunningChanged?.(false);
  }

  public dispose(): void {
    this.stop();
    if (this.visibilityHandler && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.visibilityHandler);
      this.visibilityHandler = null;
    }
    this.decodedCache.clear();
    this.loadingClips.clear();
    this.reverbIRs.clear();
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      try {
        ctx.onstatechange = null;
        void ctx.close();
      } catch {
        // ignore
      }
    }
  }

  public async setVariant(variantId: VariantId): Promise<void> {
    if (variantId === this.currentVariant && this.running && this.activeBed) {
      return;
    }
    this.currentVariant = variantId;
    if (!this.running || !this.ctx) return;

    // 4-second smooth crossfade between realms / day-night
    this.clearSfxScheduler();
    this.fadeOutVariantSfxBuses(1.5);
    this.ensureVariantSfxBuses();
    this.stopVignette();
    await this.startBedForVariant(variantId, 4.0);
    if (!this.running || this.currentVariant !== variantId) return;

    if (!this.settings.muted) {
      this.startSfxScheduler(variantId, true);
      // Preserve vignette elapsed time across realm switches so frequent rotations don't starve vignettes
      this.scheduleNextVignette(true);
    }
  }

  public async previewSfx(soundId: string): Promise<void> {
    const spec = SOUNDSCAPES[this.currentVariant];
    const sfx = spec?.sfx.find((s) => s.id === soundId);
    if (!sfx) return;

    if (!this.ctx) {
      this.ensureContext();
    }
    this.cancelMuteSuspend();
    if (this.ctx && this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    this.ensureVariantSfxBuses();
    this.applyGains();
    await this.playSfx(spec.variantId, sfx, true);
  }

  public async triggerVignetteNow(): Promise<void> {
    if (!this.ctx) {
      this.ensureContext();
    }
    this.cancelMuteSuspend();
    if (this.ctx) {
      await this.ctx.resume();
    }
    this.applyGains();
    this.stopVignette();
    await this.playVignette(this.currentVariant);
    if (this.running) {
      this.scheduleNextVignette(false);
    }
  }

  public stopVignette(): void {
    this.vignetteGen++;
    if (this.vignetteStopFn) {
      try {
        this.vignetteStopFn();
      } catch {
        // ignore
      }
      this.vignetteStopFn = null;
    }
    if (this.vignettePlaying) {
      this.vignettePlaying = false;
      this.callbacks.onVignetteState?.(false);
    }
    if (this.ctx && this.sfxDuckGain && this.sfxWetDuckGain) {
      const t = this.ctx.currentTime;
      holdParam(this.sfxDuckGain.gain, t);
      this.sfxDuckGain.gain.setTargetAtTime(1.0, t, 0.6);
      holdParam(this.sfxWetDuckGain.gain, t);
      this.sfxWetDuckGain.gain.setTargetAtTime(1.0, t, 0.6);
    }
  }

  private scheduleMuteSuspend(): void {
    this.cancelMuteSuspend();
    this.muteSuspendTimer = window.setTimeout(() => {
      this.muteSuspendTimer = null;
      if (this.running && this.settings.muted && this.ctx && this.ctx.state === "running") {
        void this.ctx.suspend().catch(() => {});
      }
    }, 260);
  }

  private cancelMuteSuspend(): void {
    if (this.muteSuspendTimer !== null) {
      window.clearTimeout(this.muteSuspendTimer);
      this.muteSuspendTimer = null;
    }
  }

  private ensureContext(): void {
    if (this.ctx) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    ctx.onstatechange = () => {
      if (
        ctx.state === "suspended" &&
        this.running &&
        !this.settings.muted &&
        typeof document !== "undefined" &&
        !document.hidden
      ) {
        void ctx.resume().catch(() => {});
      }
    };

    if (typeof document !== "undefined" && !this.visibilityHandler) {
      this.visibilityHandler = () => {
        if (!document.hidden && this.running && !this.settings.muted && this.ctx?.state === "suspended") {
          void this.ctx.resume().catch(() => {});
        }
      };
      document.addEventListener("visibilitychange", this.visibilityHandler);
    }

    // Gentle safety compressor
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 24;
    comp.ratio.value = 3;
    comp.attack.value = 0.025;
    comp.release.value = 0.28;
    this.compressor = comp;

    // Master gain (calibrated subtly so 25% is genuinely faint)
    const master = ctx.createGain();
    master.gain.value = 0;
    this.masterGain = master;

    comp.connect(master);
    master.connect(ctx.destination);

    // Reverb bus (post-fader sends from all 3 buses feed reverbInput)
    const revInput = ctx.createGain();
    revInput.gain.value = 1.0;
    const revFilter = ctx.createBiquadFilter();
    revFilter.type = "lowpass";
    revFilter.frequency.value = 3800;
    const revReturn = ctx.createGain();
    revReturn.gain.value = 0.42;
    revFilter.connect(revReturn);
    revReturn.connect(comp);
    this.reverbInput = revInput;
    this.reverbFilter = revFilter;
    this.reverbReturn = revReturn;

    // Bed bus (dry + post-fader wet send)
    this.bedBus = ctx.createGain();
    this.bedBus.connect(comp);
    this.bedReverbSend = ctx.createGain();
    this.bedReverbSend.gain.value = 0.1;
    this.bedBus.connect(this.bedReverbSend);
    this.bedReverbSend.connect(revInput);

    // SFX dry + mirrored post-fader wet bus (so muting SFX or ducking during vignettes affects wet reverb too)
    this.sfxBus = ctx.createGain();
    this.sfxDuckGain = ctx.createGain();
    this.sfxDuckGain.gain.value = 1.0;
    this.sfxBus.connect(this.sfxDuckGain);
    this.sfxDuckGain.connect(comp);

    this.sfxWetBus = ctx.createGain();
    this.sfxWetDuckGain = ctx.createGain();
    this.sfxWetDuckGain.gain.value = 1.0;
    this.sfxWetBus.connect(this.sfxWetDuckGain);
    this.sfxWetDuckGain.connect(revInput);

    // Vignette bus (dry + post-fader wet send)
    this.vignetteBus = ctx.createGain();
    this.vignetteBus.connect(comp);
    this.vignetteReverbSend = ctx.createGain();
    this.vignetteReverbSend.gain.value = 0.2;
    this.vignetteBus.connect(this.vignetteReverbSend);
    this.vignetteReverbSend.connect(revInput);

    // Initialize default reverb profile for current variant
    const initialProfile = SOUNDSCAPES[this.currentVariant]?.reverbProfile ?? "valley";
    this.setReverbProfile(initialProfile, 0);

    // Pre-generate seamless 20s noise buffers with equal-power overlap-fold, 28Hz HP, and L/R RMS norm
    this.whiteBuffer = this.buildNoiseBuffer(ctx, 20.0, "white");
    this.pinkBuffer = this.buildNoiseBuffer(ctx, 20.0, "pink");
    this.brownBuffer = this.buildNoiseBuffer(ctx, 20.0, "brown");
  }

  private ensureVariantSfxBuses(): void {
    if (!this.ctx || !this.sfxBus || !this.sfxWetBus) return;
    if (!this.variantSfxDry || !this.variantSfxWet) {
      this.variantSfxDry = this.ctx.createGain();
      this.variantSfxDry.gain.value = 1.0;
      this.variantSfxDry.connect(this.sfxBus);

      this.variantSfxWet = this.ctx.createGain();
      this.variantSfxWet.gain.value = 1.0;
      this.variantSfxWet.connect(this.sfxWetBus);
    }
  }

  private fadeOutVariantSfxBuses(fadeSec: number): void {
    if (!this.ctx || (!this.variantSfxDry && !this.variantSfxWet)) return;
    const oldDry = this.variantSfxDry;
    const oldWet = this.variantSfxWet;
    this.variantSfxDry = null;
    this.variantSfxWet = null;
    const now = this.ctx.currentTime;

    for (const node of [oldDry, oldWet]) {
      if (!node) continue;
      try {
        holdParam(node.gain, now);
        node.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
      } catch {
        // ignore
      }
    }

    window.setTimeout(() => {
      try {
        oldDry?.disconnect();
        oldWet?.disconnect();
      } catch {
        // ignore
      }
    }, Math.ceil((fadeSec + 0.2) * 1000));
  }

  private setReverbProfile(profile: ReverbProfile, crossfadeSec = 1.2): void {
    if (!this.ctx || !this.reverbInput || !this.reverbFilter) return;
    if (this.currentReverbProfile === profile && this.activeConvolver) return;

    const ctx = this.ctx;
    const ir = this.getOrBuildReverbIR(ctx, profile);
    const now = ctx.currentTime;

    const nextConv = ctx.createConvolver();
    nextConv.buffer = ir;
    const nextOut = ctx.createGain();
    this.reverbInput.connect(nextConv);
    nextConv.connect(nextOut);
    nextOut.connect(this.reverbFilter);

    const prev = this.activeConvolver;
    this.activeConvolver = { node: nextConv, outGain: nextOut };
    this.currentReverbProfile = profile;

    if (!prev || crossfadeSec <= 0.01) {
      nextOut.gain.value = 1.0;
      nextOut.gain.setValueAtTime(1.0, now);
      if (prev) {
        try {
          this.reverbInput.disconnect(prev.node);
        } catch {
          // ignore
        }
        try {
          prev.node.disconnect();
          prev.outGain.disconnect();
        } catch {
          // ignore
        }
      }
      return;
    }

    const tau = Math.max(0.05, crossfadeSec / 3.5);
    nextOut.gain.value = 0.0001;
    try {
      nextOut.gain.setValueAtTime(0.0001, now);
      nextOut.gain.setTargetAtTime(1.0, now, tau);
    } catch {
      nextOut.gain.value = 1.0;
    }

    try {
      holdParam(prev.outGain.gain, now);
      prev.outGain.gain.setTargetAtTime(0.0001, now, tau);
    } catch {
      try {
        prev.outGain.gain.value = 0.0001;
      } catch {
        // ignore
      }
    }

    window.setTimeout(() => {
      try {
        this.reverbInput?.disconnect(prev.node);
      } catch {
        // ignore
      }
      try {
        prev.node.disconnect();
        prev.outGain.disconnect();
      } catch {
        // ignore
      }
    }, Math.ceil((crossfadeSec + 0.2) * 1000));
  }

  private getOrBuildReverbIR(ctx: AudioContext, profile: ReverbProfile): AudioBuffer {
    const cached = this.reverbIRs.get(profile);
    if (cached) return cached;

    const cfg = REVERB_PROFILES[profile];
    const sr = ctx.sampleRate;
    const length = Math.floor(sr * cfg.durationSec);
    const preDelaySamples = Math.floor(sr * cfg.preDelaySec);
    const attackSamples = Math.max(1, Math.floor(sr * 0.025));
    const ir = ctx.createBuffer(2, length, sr);

    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      let lpState = 0;
      let sumSq = 0;

      for (let i = 0; i < length; i++) {
        if (i < preDelaySamples) {
          data[i] = 0;
          continue;
        }
        const rel = i - preDelaySamples;
        const frac = rel / Math.max(1, length - preDelaySamples);
        const env = Math.pow(1 - frac, cfg.decay);
        const attack = Math.min(1, rel / attackSamples);

        // Progressive HF damping: brighter early reflections, darker late tail
        const alpha = cfg.hfStart + (cfg.hfEnd - cfg.hfStart) * Math.pow(frac, 0.75);
        const white = Math.random() * 2 - 1;
        lpState += alpha * (white - lpState);

        const sample = lpState * env * attack;
        data[i] = sample;
        sumSq += sample * sample;
      }

      // Normalize RMS gently so all 4 profiles sit at consistent wet level
      const rms = Math.sqrt(sumSq / Math.max(1, length - preDelaySamples));
      const scale = rms > 1e-6 ? (cfg.gain * 0.24) / rms : 1.0;
      for (let i = preDelaySamples; i < length; i++) {
        data[i] = clamp(data[i] * scale, -0.95, 0.95);
      }
    }

    this.reverbIRs.set(profile, ir);
    return ir;
  }

  private buildNoiseBuffer(
    ctx: AudioContext,
    seconds: number,
    kind: "white" | "pink" | "brown"
  ): AudioBuffer {
    const sr = ctx.sampleRate;
    const length = Math.floor(sr * seconds);
    const fadeLen = Math.min(Math.floor(sr * 0.12), Math.floor(length / 10));
    const totalGen = length + fadeLen;
    const buffer = ctx.createBuffer(2, length, sr);

    // 1st-order ~28 Hz DC-blocking highpass coefficient
    const hpAlpha = 1 / (1 + (2 * Math.PI * 28) / sr);
    const targetRms = kind === "pink" ? 0.18 : 0.22;

    for (let ch = 0; ch < 2; ch++) {
      const tmp = new Float32Array(totalGen);

      if (kind === "white") {
        for (let i = 0; i < totalGen; i++) {
          tmp[i] = Math.random() * 2 - 1;
        }
      } else if (kind === "pink") {
        let b0 = 0,
          b1 = 0,
          b2 = 0,
          b3 = 0,
          b4 = 0,
          b5 = 0,
          b6 = 0;
        for (let i = 0; i < totalGen; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.969 * b2 + white * 0.153852;
          b3 = 0.8665 * b3 + white * 0.3104856;
          b4 = 0.55 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.016898;
          tmp[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
          b6 = white * 0.115926;
        }
      } else {
        let last = 0;
        for (let i = 0; i < totalGen; i++) {
          const white = Math.random() * 2 - 1;
          last = (last + 0.02 * white) / 1.02;
          tmp[i] = last * 3.0;
        }
      }

      // Apply ~28 Hz DC-blocking highpass
      let prevX = 0;
      let prevY = 0;
      for (let i = 0; i < totalGen; i++) {
        const x = tmp[i];
        const y = hpAlpha * (prevY + x - prevX);
        prevX = x;
        prevY = y;
        tmp[i] = y;
      }

      // Equal-power sin/cos overlap folding: fold extra tail [length..length+fadeLen) into head [0..fadeLen)
      const data = buffer.getChannelData(ch);
      const halfPi = Math.PI * 0.5;
      for (let i = 0; i < fadeLen; i++) {
        const t = i / fadeLen;
        data[i] = tmp[i] * Math.sin(t * halfPi) + tmp[length + i] * Math.cos(t * halfPi);
      }
      for (let i = fadeLen; i < length; i++) {
        data[i] = tmp[i];
      }

      // Per-channel RMS normalization so L and R are matched
      let sumSq = 0;
      for (let i = 0; i < length; i++) {
        sumSq += data[i] * data[i];
      }
      const rms = Math.sqrt(sumSq / length);
      if (rms > 1e-6) {
        const scale = targetRms / rms;
        for (let i = 0; i < length; i++) {
          data[i] = clamp(data[i] * scale, -0.98, 0.98);
        }
      }
    }

    return buffer;
  }

  private applyGains(): void {
    if (
      !this.ctx ||
      !this.masterGain ||
      !this.bedBus ||
      !this.sfxBus ||
      !this.sfxWetBus ||
      !this.vignetteBus
    ) {
      return;
    }
    const now = this.ctx.currentTime;

    // Quadratic taper + -10 dB nominal headroom so 25% master is genuinely faint & subtle
    const dimFactor = this.dimmed ? 0.5 : 1.0; // -6 dB when dimmed
    const m = this.settings.muted
      ? 0
      : Math.pow(clamp(this.settings.masterVolume, 0, 1), 1.65) * 0.42 * dimFactor;
    holdParam(this.masterGain.gain, now);
    this.masterGain.gain.setTargetAtTime(m, now, 0.06);

    const bedLevel = clamp(this.settings.bedVolume, 0, 1) * 0.72;
    holdParam(this.bedBus.gain, now);
    this.bedBus.gain.setTargetAtTime(bedLevel, now, 0.08);

    const sfxLevel = clamp(this.settings.sfxVolume, 0, 1) * 0.85;
    holdParam(this.sfxBus.gain, now);
    this.sfxBus.gain.setTargetAtTime(sfxLevel, now, 0.08);
    holdParam(this.sfxWetBus.gain, now);
    this.sfxWetBus.gain.setTargetAtTime(sfxLevel, now, 0.08);

    const vigLevel = clamp(this.settings.vignetteVolume, 0, 1) * 0.58;
    holdParam(this.vignetteBus.gain, now);
    this.vignetteBus.gain.setTargetAtTime(vigLevel, now, 0.08);
  }

  private async getOverrideBuffer(clipPath: string | undefined): Promise<AudioBuffer | null> {
    if (!clipPath || !this.ctx || !this.callbacks.loadOverrideClip) return null;
    if (this.decodedCache.has(clipPath)) {
      // Refresh LRU recency
      const hit = this.decodedCache.get(clipPath)!;
      this.decodedCache.delete(clipPath);
      this.decodedCache.set(clipPath, hit);
      return hit;
    }
    if (this.loadingClips.has(clipPath)) {
      return this.loadingClips.get(clipPath)!;
    }
    const promise = (async () => {
      try {
        const clip = await this.callbacks.loadOverrideClip!(clipPath);
        if (!clip || !clip.base64 || !this.ctx) return null;
        const ab = base64ToArrayBuffer(clip.base64);
        const decoded = await this.ctx.decodeAudioData(ab.slice(0));
        while (this.decodedCache.size >= DECODED_CACHE_MAX) {
          const oldest = this.decodedCache.keys().next().value;
          if (oldest !== undefined) {
            this.decodedCache.delete(oldest);
          } else {
            break;
          }
        }
        this.decodedCache.set(clipPath, decoded);
        return decoded;
      } catch {
        return null;
      } finally {
        this.loadingClips.delete(clipPath);
      }
    })();
    this.loadingClips.set(clipPath, promise);
    return promise;
  }

  private fadeOutBed(fadeSec: number): void {
    if (!this.activeBed || !this.ctx) return;
    const old = this.activeBed;
    this.activeBed = null;
    const now = this.ctx.currentTime;
    const safeFade = Math.max(0.05, fadeSec);
    const tau = safeFade / 3.5;
    try {
      const cur = Math.min(old.gainNode.gain.value, old.targetGain);
      holdParam(old.gainNode.gain, now, cur);
      old.gainNode.gain.setTargetAtTime(0.0001, now, tau);
    } catch {
      try {
        old.gainNode.gain.value = 0.0001;
      } catch {
        // ignore
      }
    }
    window.setTimeout(() => {
      try {
        old.stop();
      } catch {
        // ignore
      }
    }, Math.ceil((safeFade + 0.2) * 1000));
  }

  private async startBedForVariant(variantId: VariantId, crossfadeSec: number): Promise<void> {
    if (!this.ctx || !this.bedBus) return;
    const spec = SOUNDSCAPES[variantId];
    if (!spec) return;

    // Fetch/decode any override bed BEFORE fading out the old bed to eliminate transition gaps
    const overridePath = this.overrides[variantId]?.bed;
    const overrideBuf = await this.getOverrideBuffer(overridePath);

    // Guard against variant changing while async decode was in flight
    if (!this.running || this.currentVariant !== variantId || !this.ctx || !this.bedBus) {
      return;
    }

    // Update room reverb IR and post-fader bed reverb send smoothly
    this.setReverbProfile(spec.reverbProfile, Math.min(2.0, crossfadeSec));
    const ctx = this.ctx;
    const now = ctx.currentTime;
    if (this.bedReverbSend) {
      try {
        holdParam(this.bedReverbSend.gain, now);
        this.bedReverbSend.gain.linearRampToValueAtTime(
          spec.bed.reverbSend * 0.35,
          now + Math.max(0.1, crossfadeSec)
        );
      } catch {
        // ignore
      }
    }

    this.fadeOutBed(crossfadeSec);

    const safeFade = Math.max(0.05, crossfadeSec);
    const tau = safeFade / 3.5;
    const bedGain = ctx.createGain();
    bedGain.gain.value = 0.0001;
    try {
      bedGain.gain.setValueAtTime(0.0001, now);
      bedGain.gain.setTargetAtTime(spec.bed.gain, now, tau);
    } catch {
      bedGain.gain.value = spec.bed.gain;
    }

    // Soft realism lowpass ceiling
    const ceiling = ctx.createBiquadFilter();
    ceiling.type = "lowpass";
    ceiling.frequency.value = Math.min(6200, overrideBuf ? 5800 : spec.bed.lowpassHz);

    ceiling.connect(bedGain);
    bedGain.connect(this.bedBus);

    if (overrideBuf) {
      const src = ctx.createBufferSource();
      src.buffer = overrideBuf;
      src.loop = true;
      src.connect(ceiling);
      src.start(now);
      this.activeBed = {
        gainNode: bedGain,
        targetGain: spec.bed.gain,
        stop: () => {
          try {
            src.stop();
          } catch {
            // ignore
          }
          try {
            src.disconnect();
            ceiling.disconnect();
            bedGain.disconnect();
          } catch {
            // ignore
          }
        },
      };
      return;
    }

    // Procedural noise air bed with dual incommensurate LFO breathing
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = spec.bed.noise === "brown" ? this.brownBuffer : this.pinkBuffer;
    noiseSrc.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = spec.bed.bandpassHz;
    bp.Q.value = spec.bed.bandpassQ;

    const lfo = ctx.createOscillator();
    lfo.type = "sine";
    lfo.frequency.value = spec.bed.lfoHz;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = spec.bed.lfoDepthHz;
    lfo.connect(lfoGain);
    lfoGain.connect(bp.frequency);

    // Second incommensurate LFO (golden ratio) to eliminate periodic sine monotony
    const lfo2 = ctx.createOscillator();
    lfo2.type = "sine";
    lfo2.frequency.value = spec.bed.lfoHz * 0.618;
    const lfo2Gain = ctx.createGain();
    lfo2Gain.gain.value = spec.bed.lfoDepthHz * 0.55;
    lfo2.connect(lfo2Gain);
    lfo2Gain.connect(bp.frequency);

    const bpMix = ctx.createGain();
    bpMix.gain.value = 0.55;
    const directMix = ctx.createGain();
    directMix.gain.value = 0.55;

    noiseSrc.connect(bp);
    bp.connect(bpMix);
    bpMix.connect(ceiling);

    noiseSrc.connect(directMix);
    directMix.connect(ceiling);

    noiseSrc.start(now, randRange(0, 12.0));
    lfo.start(now);
    lfo2.start(now);

    this.activeBed = {
      gainNode: bedGain,
      targetGain: spec.bed.gain,
      stop: () => {
        try {
          noiseSrc.stop();
          lfo.stop();
          lfo2.stop();
        } catch {
          // ignore
        }
        try {
          noiseSrc.disconnect();
          lfo.disconnect();
          lfoGain.disconnect();
          lfo2.disconnect();
          lfo2Gain.disconnect();
          bp.disconnect();
          bpMix.disconnect();
          directMix.disconnect();
          ceiling.disconnect();
          bedGain.disconnect();
        } catch {
          // ignore
        }
      },
    };
  }

  private clearSfxScheduler(): void {
    this.sfxSchedulerGen++;
    if (this.sfxSchedulerTimer !== null) {
      window.clearTimeout(this.sfxSchedulerTimer);
      this.sfxSchedulerTimer = null;
    }
  }

  private startSfxScheduler(variantId: VariantId, isInitial: boolean): void {
    this.clearSfxScheduler();
    const spec = SOUNDSCAPES[variantId];
    if (!spec || !this.running || this.settings.muted) return;

    const gen = this.sfxSchedulerGen;

    // Aggregate Poisson rate across all SFX (6 core + 2 rare storytelling micro-SFX)
    let totalRate = 0;
    for (const sfx of spec.sfx) {
      const meanSec = Math.max(2, (sfx.minSec + sfx.maxSec) * 0.5);
      totalRate += 1 / meanSec;
    }

    const scheduleTick = (initial: boolean) => {
      // Slow macro-density breathing (period ~150s)
      const density =
        0.78 + 0.32 * Math.sin((Date.now() / 1000) * ((2 * Math.PI) / 150) + this.densityPhase);
      const effectiveRate = Math.max(0.05, totalRate * density);

      let delaySec: number;
      if (initial) {
        delaySec = randRange(1.4, 3.8);
      } else {
        const u = clamp(Math.random(), 0.001, 0.999);
        const expSample = -Math.log(1 - u) / effectiveRate;
        delaySec = clamp(expSample, 2.0, 14.0);
      }

      this.sfxSchedulerTimer = window.setTimeout(async () => {
        this.sfxSchedulerTimer = null;
        if (
          gen !== this.sfxSchedulerGen ||
          !this.running ||
          this.currentVariant !== variantId ||
          this.settings.muted
        ) {
          return;
        }

        if (this.activeSfxCount < 3) {
          const picked = this.pickWeightedSfx(spec.sfx);
          if (picked) {
            this.lastSfxFiredAt.set(picked.id, Date.now());
            this.lastSfxId = picked.id;
            await this.playSfx(variantId, picked, false);
          }
        }

        if (
          gen === this.sfxSchedulerGen &&
          this.running &&
          this.currentVariant === variantId &&
          !this.settings.muted
        ) {
          scheduleTick(false);
        }
      }, Math.round(delaySec * 1000));
    };

    scheduleTick(isInitial);
  }

  private pickWeightedSfx(sfxList: SfxSpec[]): SfxSpec | null {
    const nowMs = Date.now();
    const candidates: Array<{ sfx: SfxSpec; weight: number }> = [];
    let totalWeight = 0;

    for (const sfx of sfxList) {
      const lastAt = this.lastSfxFiredAt.get(sfx.id) || 0;
      const elapsedSec = (nowMs - lastAt) / 1000;
      if (lastAt > 0 && elapsedSec < sfx.cooldownSec) {
        continue;
      }
      const meanSec = Math.max(2, (sfx.minSec + sfx.maxSec) * 0.5);
      let weight = 1 / meanSec;
      // Recency penalty so the same sound doesn't repeat back-to-back
      if (sfx.id === this.lastSfxId) {
        weight *= 0.2;
      } else if (lastAt > 0) {
        const recovery = clamp((elapsedSec - sfx.cooldownSec) / Math.max(2, sfx.minSec), 0, 1);
        weight *= 0.35 + 0.65 * recovery;
      }
      candidates.push({ sfx, weight });
      totalWeight += weight;
    }

    if (candidates.length === 0 || totalWeight <= 0) return null;

    let r = Math.random() * totalWeight;
    for (const c of candidates) {
      r -= c.weight;
      if (r <= 0) return c.sfx;
    }
    return candidates[candidates.length - 1].sfx;
  }

  private createSfxChannel(
    panRange: number,
    lowpassHz: number,
    reverbSendAmt: number,
    panDriftDurationSec = 0
  ): {
    input: GainNode;
    clipGain: GainNode;
    cleanup: (afterSec: number) => void;
  } {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    this.ensureVariantSfxBuses();

    const input = ctx.createGain();
    const panner = ctx.createStereoPanner();
    const startPan = randRange(-panRange, panRange);
    panner.pan.setValueAtTime(startPan, now);

    if (panDriftDurationSec > 0.2) {
      const dir = startPan > 0.25 ? -1 : startPan < -0.25 ? 1 : Math.random() < 0.5 ? -1 : 1;
      const endPan = clamp(startPan + dir * randRange(0.22, 0.45), -0.82, 0.82);
      panner.pan.linearRampToValueAtTime(endPan, now + panDriftDurationSec);
    }

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = Math.min(6200, lowpassHz * randRange(0.9, 1.1));

    const clipGain = ctx.createGain();
    input.connect(panner);
    panner.connect(lp);
    lp.connect(clipGain);
    clipGain.connect(this.variantSfxDry!);

    let revSend: GainNode | null = null;
    if (this.variantSfxWet && reverbSendAmt > 0) {
      revSend = ctx.createGain();
      revSend.gain.value = reverbSendAmt * 0.55;
      clipGain.connect(revSend);
      revSend.connect(this.variantSfxWet);
    }

    const cleanup = (afterSec: number) => {
      window.setTimeout(() => {
        try {
          input.disconnect();
          panner.disconnect();
          lp.disconnect();
          clipGain.disconnect();
          revSend?.disconnect();
        } catch {
          // ignore
        }
      }, Math.ceil((afterSec + 0.5) * 1000));
    };

    return { input, clipGain, cleanup };
  }

  private async playSfx(variantId: VariantId, sfx: SfxSpec, isPreview: boolean): Promise<void> {
    if (!this.ctx || !this.sfxBus) return;

    // Increment synchronously BEFORE async decode to eliminate concurrent race
    this.activeSfxCount++;
    let scheduledDecrement = false;

    try {
      const overridePath = this.overrides[variantId]?.sfx?.[sfx.id];
      const overrideBuf = await this.getOverrideBuffer(overridePath);

      if (!this.ctx || !this.sfxBus) return;
      if (!isPreview && (!this.running || this.currentVariant !== variantId || this.settings.muted)) {
        return;
      }

      const ctx = this.ctx;
      const now = ctx.currentTime;
      const gainScale = sfx.gain * (isPreview ? 1.25 : randRange(0.75, 1.05));
      const freqScale = (sfx.freqScale ?? 1.0) * randRange(0.92, 1.08);
      const durScale = (sfx.durationScale ?? 1.0) * randRange(0.88, 1.15);
      const isInterior = variantId.startsWith("hobbit-hole-");
      const panRange = isInterior ? 0.45 : 0.75;

      let totalDurSec = 2.4;

      if (overrideBuf) {
        const playbackRate = randRange(0.96, 1.04);
        totalDurSec = Math.max(0.02, overrideBuf.duration / playbackRate);
        const driftDur = MOVING_SFX_RECIPES.has(sfx.recipe) ? totalDurSec : 0;
        const ch = this.createSfxChannel(panRange, 6200, sfx.reverbSend, driftDur);
        const attackSec = Math.min(0.08, totalDurSec * 0.25);
        const releaseSec = Math.min(0.15, totalDurSec * 0.35);
        const holdEndSec = Math.max(attackSec, totalDurSec - releaseSec);
        ch.clipGain.gain.setValueAtTime(0.0001, now);
        ch.clipGain.gain.linearRampToValueAtTime(gainScale, now + attackSec);
        ch.clipGain.gain.setValueAtTime(gainScale, now + holdEndSec);
        ch.clipGain.gain.linearRampToValueAtTime(0.0001, now + totalDurSec);

        const src = ctx.createBufferSource();
        src.buffer = overrideBuf;
        src.playbackRate.value = playbackRate;
        src.connect(ch.input);
        src.start(now);
        ch.cleanup(totalDurSec);
      } else {
        totalDurSec = this.synthesizeSfx(sfx, gainScale, freqScale, durScale, panRange);
      }

      this.callbacks.onSfxFired?.(sfx.id, Math.max(700, Math.round(totalDurSec * 1000)));
      scheduledDecrement = true;
      window.setTimeout(() => {
        this.activeSfxCount = Math.max(0, this.activeSfxCount - 1);
      }, Math.ceil(totalDurSec * 1000));
    } finally {
      if (!scheduledDecrement) {
        this.activeSfxCount = Math.max(0, this.activeSfxCount - 1);
      }
    }
  }

  private synthesizeSfx(
    sfx: SfxSpec,
    gain: number,
    fScale: number,
    dScale: number,
    panRange: number
  ): number {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const driftDur = MOVING_SFX_RECIPES.has(sfx.recipe) ? 3.5 * dScale : 0;
    const ch = this.createSfxChannel(panRange, 6000, sfx.reverbSend, driftDur);
    ch.clipGain.gain.value = gain;

    const spawnNoise = (
      kind: "white" | "pink" | "brown",
      dur: number,
      filterType: BiquadFilterType,
      freqStart: number,
      freqEnd: number,
      q: number,
      attack: number,
      peak: number,
      offset = 0
    ) => {
      const safeDur = Math.max(0.03, dur);
      const safeAttack = Math.min(attack, safeDur * 0.85);

      const src = ctx.createBufferSource();
      src.buffer =
        kind === "brown" ? this.brownBuffer : kind === "pink" ? this.pinkBuffer : this.whiteBuffer;
      src.loop = true;

      const f = ctx.createBiquadFilter();
      f.type = filterType;
      f.Q.value = q;
      f.frequency.setValueAtTime(Math.max(30, freqStart), now + offset);
      f.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), now + offset + safeDur);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now + offset);
      env.gain.linearRampToValueAtTime(peak, now + offset + safeAttack);
      env.gain.exponentialRampToValueAtTime(0.0001, now + offset + safeDur);

      src.connect(f);
      f.connect(env);
      env.connect(ch.input);
      src.start(now + offset, randRange(0, 14.0));
      src.stop(now + offset + safeDur + 0.05);
    };

    const spawnTone = (
      type: OscillatorType,
      fStart: number,
      fEnd: number,
      dur: number,
      attack: number,
      peak: number,
      offset = 0,
      filterOpts?: ToneFilterOpts
    ) => {
      const safeDur = Math.max(0.03, dur);
      const safeAttack = Math.min(attack, safeDur * 0.85);

      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(25, fStart), now + offset);
      if (fEnd !== fStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(25, fEnd), now + offset + safeDur);
      }

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now + offset);
      env.gain.linearRampToValueAtTime(peak, now + offset + safeAttack);
      env.gain.exponentialRampToValueAtTime(0.0001, now + offset + safeDur);

      if (filterOpts) {
        const vf = ctx.createBiquadFilter();
        vf.type = filterOpts.type;
        vf.Q.value = filterOpts.q ?? 1.5;
        vf.frequency.setValueAtTime(Math.max(40, filterOpts.freqStart), now + offset);
        if (filterOpts.freqEnd && filterOpts.freqEnd !== filterOpts.freqStart) {
          vf.frequency.exponentialRampToValueAtTime(
            Math.max(40, filterOpts.freqEnd),
            now + offset + safeDur
          );
        }
        osc.connect(vf);
        vf.connect(env);
      } else {
        osc.connect(env);
      }

      env.connect(ch.input);
      osc.start(now + offset);
      osc.stop(now + offset + safeDur + 0.05);
    };

    let dur = 2.5 * dScale;

    switch (sfx.recipe) {
      case "rumble":
        dur = 4.2 * dScale;
        spawnNoise("brown", dur, "lowpass", 130 * fScale, 75 * fScale, 1.2, 1.3, 0.9);
        spawnTone("sine", 54 * fScale, 39 * fScale, dur, 1.1, 0.45);
        break;

      case "tremor":
        dur = 4.8 * dScale;
        spawnNoise("brown", dur, "lowpass", 160 * fScale, 60 * fScale, 1.5, 0.5, 0.95);
        spawnTone("triangle", 46 * fScale, 32 * fScale, dur, 0.4, 0.55);
        break;

      case "wind-gust":
        dur = 4.4 * dScale;
        spawnNoise("pink", dur, "bandpass", 240 * fScale, 520 * fScale, 2.2, 1.5, 0.8);
        spawnNoise("pink", dur * 0.85, "bandpass", 460 * fScale, 220 * fScale, 2.8, 1.8, 0.45, 0.4);
        break;

      case "hiss":
        dur = 2.6 * dScale;
        spawnNoise("white", dur, "bandpass", 2600 * fScale, 1600 * fScale, 1.8, 0.45, 0.42);
        break;

      case "march": {
        const steps = 4 + Math.floor(Math.random() * 3);
        const stepGap = 0.62;
        dur = steps * stepGap + 0.8;
        for (let i = 0; i < steps; i++) {
          const t = i * stepGap;
          const amp = 0.55 * (1 - Math.abs(i - steps / 2) / (steps + 1));
          spawnTone("sine", 78 * fScale, 42 * fScale, 0.28, 0.015, amp, t);
          spawnNoise("brown", 0.22, "bandpass", 220 * fScale, 110 * fScale, 1.5, 0.01, amp * 0.6, t);
        }
        break;
      }

      case "whistle":
        dur = 3.4 * dScale;
        spawnNoise("pink", dur, "bandpass", 620 * fScale, 920 * fScale, 14, 1.1, 0.55);
        spawnTone("sine", 640 * fScale, 790 * fScale, dur * 0.8, 1.0, 0.14, 0.2);
        break;

      case "songbird": {
        const notes = 3 + Math.floor(Math.random() * 3);
        dur = notes * 0.24 + 0.45;
        const base = randRange(1850, 2650) * fScale;
        for (let i = 0; i < notes; i++) {
          const t = i * randRange(0.16, 0.25);
          const f1 = base * randRange(0.88, 1.18);
          const f2 = f1 * randRange(0.84, 1.24);
          spawnTone("sine", f1, f2, 0.15, 0.02, 0.35, t);
        }
        break;
      }

      case "brook":
        dur = 3.2 * dScale;
        spawnNoise("pink", dur, "bandpass", 950 * fScale, 1450 * fScale, 2.0, 0.7, 0.5);
        for (let i = 0; i < 4; i++) {
          const t = randRange(0.15, dur - 0.5);
          spawnTone(
            "sine",
            randRange(700, 1300) * fScale,
            randRange(1100, 1800) * fScale,
            0.11,
            0.015,
            0.16,
            t
          );
        }
        break;

      case "cart":
        dur = 3.6 * dScale;
        spawnNoise("brown", dur, "bandpass", 170 * fScale, 140 * fScale, 1.6, 1.0, 0.6);
        for (let i = 0; i < 4; i++) {
          spawnTone("triangle", 190 * fScale, 135 * fScale, 0.32, 0.06, 0.14, 0.4 + i * 0.72);
        }
        break;

      case "leaves":
        dur = 2.8 * dScale;
        spawnNoise("pink", dur, "bandpass", 1800 * fScale, 2600 * fScale, 1.6, 0.6, 0.48);
        spawnNoise("white", dur * 0.7, "bandpass", 3100 * fScale, 2100 * fScale, 2.2, 0.5, 0.2, 0.35);
        break;

      case "crickets": {
        // AM-modulated stridulation pulses instead of fatiguing pure sine
        const chirps = 4 + Math.floor(Math.random() * 3);
        dur = chirps * 0.38 + 0.35;
        const carrierHz = randRange(3350, 3750) * fScale;
        const amRate = randRange(36, 46);

        const carrier = ctx.createOscillator();
        carrier.type = "sine";
        carrier.frequency.value = carrierHz;

        const amOsc = ctx.createOscillator();
        amOsc.type = "sine";
        amOsc.frequency.value = amRate;
        const amDepth = ctx.createGain();
        amDepth.gain.value = 0.45;

        const amGate = ctx.createGain();
        amGate.gain.value = 0.5;
        amOsc.connect(amDepth);
        amDepth.connect(amGate.gain);

        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = carrierHz;
        bp.Q.value = 3.2;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, now);
        for (let i = 0; i < chirps; i++) {
          const t = now + i * 0.38;
          env.gain.setValueAtTime(0.0001, t);
          env.gain.linearRampToValueAtTime(0.22, t + 0.018);
          env.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
          env.gain.setValueAtTime(0.0001, t + 0.16);
          env.gain.linearRampToValueAtTime(0.16, t + 0.175);
          env.gain.exponentialRampToValueAtTime(0.0001, t + 0.27);
        }

        carrier.connect(amGate);
        amGate.connect(bp);
        bp.connect(env);
        env.connect(ch.input);

        carrier.start(now);
        amOsc.start(now);
        carrier.stop(now + dur + 0.05);
        amOsc.stop(now + dur + 0.05);
        break;
      }

      case "owl":
        dur = 2.3 * dScale;
        spawnTone("sine", 430 * fScale, 410 * fScale, 0.48, 0.08, 0.42, 0.0);
        spawnTone("sine", 405 * fScale, 365 * fScale, 0.88, 0.12, 0.46, 0.72);
        break;

      case "crackle": {
        const pops = 4 + Math.floor(Math.random() * 4);
        dur = 2.2 * dScale;
        spawnNoise("brown", dur, "bandpass", 260 * fScale, 200 * fScale, 1.2, 0.35, 0.35);
        for (let i = 0; i < pops; i++) {
          const t = randRange(0.05, dur - 0.18);
          spawnNoise(
            "white",
            0.045,
            "bandpass",
            randRange(1800, 3800) * fScale,
            1200,
            2.5,
            0.004,
            randRange(0.28, 0.55),
            t
          );
        }
        break;
      }

      case "firework":
        dur = 2.2 * dScale;
        spawnTone("sine", 110 * fScale, 44 * fScale, 0.65, 0.02, 0.65, 0);
        spawnNoise("pink", 1.5, "lowpass", 650 * fScale, 180 * fScale, 1.0, 0.05, 0.55, 0.04);
        break;

      case "latch":
        dur = 0.65;
        spawnNoise("white", 0.07, "bandpass", 1300 * fScale, 800 * fScale, 3.0, 0.005, 0.5, 0);
        spawnTone("triangle", 280 * fScale, 160 * fScale, 0.12, 0.006, 0.38, 0.09);
        break;

      case "simmer":
        dur = 3.4 * dScale;
        spawnNoise("pink", dur, "bandpass", 1400 * fScale, 1750 * fScale, 2.4, 0.8, 0.34);
        spawnTone("sine", 1120 * fScale, 1180 * fScale, dur * 0.7, 0.9, 0.07, 0.4);
        break;

      case "quill": {
        const strokes = 3 + Math.floor(Math.random() * 3);
        dur = strokes * 0.32 + 0.3;
        for (let i = 0; i < strokes; i++) {
          const t = i * randRange(0.24, 0.34);
          spawnNoise("white", 0.16, "bandpass", 2400 * fScale, 3200 * fScale, 2.6, 0.03, 0.28, t);
        }
        break;
      }

      case "clock-tick": {
        const ticks = 4;
        dur = ticks * 0.95 + 0.2;
        for (let i = 0; i < ticks; i++) {
          const f = (i % 2 === 0 ? 1550 : 1220) * fScale;
          spawnNoise("white", 0.035, "bandpass", f, f * 0.85, 6.0, 0.003, 0.34, i * 0.92);
        }
        break;
      }

      case "page-turn":
        dur = 0.85;
        spawnNoise("pink", 0.55, "bandpass", 1450 * fScale, 2400 * fScale, 1.4, 0.14, 0.48, 0);
        break;

      case "clock-chime": {
        dur = 3.8;
        const notes = [523.25, 440, 392];
        notes.forEach((hz, i) => {
          spawnTone("sine", hz * fScale, hz * fScale, 2.1, 0.02, 0.26, i * 0.65);
          spawnTone("sine", hz * 2 * fScale, hz * 2 * fScale, 1.2, 0.02, 0.08, i * 0.65);
        });
        break;
      }

      case "clink":
        dur = 0.9;
        spawnTone("sine", 2480 * fScale, 2460 * fScale, 0.42, 0.006, 0.25, 0);
        spawnTone("sine", 3720 * fScale, 3700 * fScale, 0.28, 0.005, 0.12, 0.02);
        break;

      case "creak":
        // Per-voice woody lowpass/formant filter softens raw sawtooth
        dur = 1.65 * dScale;
        spawnTone("sawtooth", 145 * fScale, 108 * fScale, dur, 0.25, 0.22, 0, {
          type: "bandpass",
          freqStart: 480 * fScale,
          freqEnd: 290 * fScale,
          q: 2.6,
        });
        spawnNoise("brown", dur, "bandpass", 280 * fScale, 190 * fScale, 4.5, 0.2, 0.36, 0);
        break;

      case "waterfall":
        dur = 4.6 * dScale;
        spawnNoise("pink", dur, "bandpass", 680 * fScale, 820 * fScale, 0.9, 1.3, 0.65);
        spawnNoise("brown", dur, "lowpass", 280 * fScale, 240 * fScale, 0.8, 1.4, 0.45);
        break;

      case "hoofbeats": {
        const beats = 6;
        dur = beats * 0.29 + 0.5;
        for (let i = 0; i < beats; i++) {
          const t = i * 0.27 + (i % 2 === 1 ? 0.04 : 0);
          const env = 0.4 * Math.sin(((i + 0.5) / beats) * Math.PI);
          spawnNoise("pink", 0.07, "bandpass", 520 * fScale, 300 * fScale, 2.5, 0.006, env, t);
          spawnTone("triangle", 160 * fScale, 95 * fScale, 0.08, 0.005, env * 0.7, t);
        }
        break;
      }

      case "drip": {
        const drips = 1 + Math.floor(Math.random() * 2);
        dur = drips * 0.75 + 0.6;
        for (let i = 0; i < drips; i++) {
          const t = i * randRange(0.45, 0.85);
          const f = randRange(720, 1280) * fScale;
          spawnTone("sine", f, f * 1.48, 0.14, 0.008, 0.34, t);
        }
        break;
      }

      case "chime": {
        dur = 3.2;
        const base = randRange(880, 1320) * fScale;
        [1, 1.5, 2.02].forEach((mult, idx) => {
          spawnTone(
            "sine",
            base * mult,
            base * mult,
            2.2 - idx * 0.4,
            0.03,
            0.22 / (idx + 1),
            idx * 0.22
          );
        });
        break;
      }

      case "banner":
        dur = 2.6 * dScale;
        spawnNoise("brown", dur, "bandpass", 210 * fScale, 320 * fScale, 1.8, 0.3, 0.55);
        spawnNoise("pink", 0.35, "bandpass", 420 * fScale, 240 * fScale, 1.4, 0.04, 0.45, 0.45);
        break;

      case "eagle":
        dur = 1.9 * dScale;
        spawnTone("sine", 2350 * fScale, 1480 * fScale, 1.15, 0.08, 0.26, 0);
        spawnTone("triangle", 1175 * fScale, 740 * fScale, 1.1, 0.1, 0.12, 0.02);
        break;

      case "murmur":
        dur = 3.5 * dScale;
        spawnNoise("pink", dur, "bandpass", 480 * fScale, 620 * fScale, 2.6, 1.0, 0.42);
        spawnNoise("pink", dur * 0.8, "bandpass", 820 * fScale, 540 * fScale, 3.0, 0.9, 0.26, 0.4);
        break;

      case "bell":
        dur = 4.6;
        [1, 2.0, 2.76].forEach((ratio, idx) => {
          spawnTone(
            "sine",
            246 * ratio * fScale,
            245 * ratio * fScale,
            4.2 / (idx + 1),
            0.02,
            0.32 / (idx + 1),
            0
          );
        });
        break;

      case "torch":
        dur = 2.6 * dScale;
        spawnNoise("brown", dur, "bandpass", 280 * fScale, 460 * fScale, 1.2, 0.45, 0.55);
        spawnNoise("pink", dur * 0.6, "bandpass", 1200 * fScale, 850 * fScale, 2.0, 0.2, 0.25, 0.3);
        break;

      case "horn":
        // Warm distant brass lowpass filter on sawtooth
        dur = 4.4 * dScale;
        spawnTone("sawtooth", 146.8 * fScale, 148.5 * fScale, dur, 0.9, 0.26, 0, {
          type: "lowpass",
          freqStart: 420 * fScale,
          freqEnd: 880 * fScale,
          q: 1.5,
        });
        spawnTone("triangle", 220 * fScale, 222 * fScale, dur * 0.9, 1.0, 0.16, 0.15, {
          type: "lowpass",
          freqStart: 640 * fScale,
          freqEnd: 920 * fScale,
          q: 1.2,
        });
        break;

      case "footsteps": {
        const steps = 4 + Math.floor(Math.random() * 2);
        dur = steps * 0.65 + 0.4;
        for (let i = 0; i < steps; i++) {
          const t = i * 0.62;
          spawnNoise("pink", 0.09, "bandpass", 420 * fScale, 240 * fScale, 1.8, 0.01, 0.38, t);
          spawnTone("sine", 110 * fScale, 65 * fScale, 0.1, 0.008, 0.3, t);
        }
        break;
      }

      case "shimmer": {
        const noteDur = 2.8 * dScale;
        const freqs = [587.3, 880, 1174.6, 1480];
        const lastEnd = (freqs.length - 1) * 0.22 + noteDur;
        dur = Math.max(3.8 * dScale, lastEnd + 0.15);
        freqs.forEach((hz, i) => {
          spawnTone("sine", hz * fScale, hz * 1.006 * fScale, noteDur, 0.9, 0.12, i * 0.22);
        });
        break;
      }

      case "pebble": {
        const hits = 5 + Math.floor(Math.random() * 4);
        dur = 1.6;
        for (let i = 0; i < hits; i++) {
          const t = i * randRange(0.08, 0.19);
          spawnNoise(
            "white",
            0.04,
            "bandpass",
            randRange(900, 2200) * fScale,
            700,
            3.5,
            0.004,
            0.42 * (1 - i / (hits + 2)),
            t
          );
        }
        break;
      }

      case "drum":
        // Iconic distant deep double-thud: doom... doom
        dur = 2.8;
        [0, 0.78].forEach((t, idx) => {
          spawnTone("sine", (idx === 0 ? 64 : 58) * fScale, 34 * fScale, 0.95, 0.018, 0.72, t);
          spawnNoise("brown", 0.45, "lowpass", 150 * fScale, 70 * fScale, 1.2, 0.012, 0.48, t);
        });
        break;

      case "wave":
        dur = 5.2 * dScale;
        spawnNoise("pink", dur, "lowpass", 180 * fScale, 920 * fScale, 0.85, 2.1, 0.65, 0);
        spawnNoise("brown", dur * 0.9, "lowpass", 320 * fScale, 120 * fScale, 0.9, 1.5, 0.45, 0.5);
        break;

      case "seagull":
        dur = 1.8 * dScale;
        spawnTone("sine", 1680 * fScale, 1220 * fScale, 0.55, 0.06, 0.22, 0);
        spawnTone("sine", 1520 * fScale, 1140 * fScale, 0.48, 0.06, 0.16, 0.65);
        break;

      case "sail-snap":
        dur = 0.95;
        spawnNoise("brown", 0.32, "bandpass", 240 * fScale, 120 * fScale, 1.2, 0.015, 0.65, 0);
        spawnNoise("pink", 0.45, "bandpass", 650 * fScale, 320 * fScale, 1.6, 0.04, 0.35, 0.14);
        break;

      case "bellows":
        dur = 3.2 * dScale;
        spawnNoise("brown", dur, "bandpass", 180 * fScale, 480 * fScale, 1.6, 1.1, 0.68, 0);
        break;

      case "anvil": {
        const strikes = 1 + Math.floor(Math.random() * 2);
        dur = strikes * 1.15 + 1.2;
        for (let i = 0; i < strikes; i++) {
          const t = i * 1.05;
          [520, 1085, 1690].forEach((hz, k) => {
            spawnTone(
              "triangle",
              hz * fScale,
              hz * 0.995 * fScale,
              1.4 / (k + 1),
              0.005,
              0.24 / (k + 1),
              t
            );
          });
        }
        break;
      }

      case "crow":
        // Nasal formant bandpass on sawtooth avoids harsh synth buzz
        dur = 1.5;
        [0, 0.42].forEach((t) => {
          spawnTone("sawtooth", 760 * fScale, 590 * fScale, 0.26, 0.03, 0.2, t, {
            type: "bandpass",
            freqStart: 1220 * fScale,
            freqEnd: 880 * fScale,
            q: 2.8,
          });
          spawnNoise("pink", 0.26, "bandpass", 1150 * fScale, 820 * fScale, 3.0, 0.02, 0.22, t);
        });
        break;

      case "sheep-bleat": {
        // Distant pastoral sheep bleat with gentle formant filtering and subtle vocal warble
        dur = 1.35 * dScale;
        const safeDur = Math.max(0.03, 0.88 * dScale);
        const safeAttack = Math.min(0.09, safeDur * 0.85);
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(305 * fScale, now);
        osc.frequency.exponentialRampToValueAtTime(265 * fScale, now + safeDur);

        const vib = ctx.createOscillator();
        vib.type = "sine";
        vib.frequency.value = randRange(15, 19);
        const vibGain = ctx.createGain();
        vibGain.gain.value = 14 * fScale;
        vib.connect(vibGain);
        vibGain.connect(osc.frequency);

        const formant = ctx.createBiquadFilter();
        formant.type = "bandpass";
        formant.frequency.setValueAtTime(760 * fScale, now);
        formant.frequency.exponentialRampToValueAtTime(590 * fScale, now + safeDur);
        formant.Q.value = 3.4;

        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 1350 * fScale;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(0.26, now + safeAttack);
        env.gain.exponentialRampToValueAtTime(0.0001, now + safeDur);

        osc.connect(formant);
        formant.connect(lp);
        lp.connect(env);
        env.connect(ch.input);

        osc.start(now);
        vib.start(now);
        osc.stop(now + safeDur + 0.05);
        vib.stop(now + safeDur + 0.05);
        break;
      }

      case "grass-sway":
        // Soft breeze sweeping through tall grass or autumn leaves
        dur = 3.4 * dScale;
        spawnNoise("pink", dur, "bandpass", 920 * fScale, 1580 * fScale, 1.5, 1.1, 0.42, 0);
        spawnNoise("pink", dur * 0.78, "bandpass", 1420 * fScale, 780 * fScale, 1.8, 0.9, 0.28, 0.45);
        break;

      case "teacup-clink":
        // Delicate warm porcelain teacup & saucer clink
        dur = 0.95;
        spawnTone("sine", 2180 * fScale, 2165 * fScale, 0.42, 0.005, 0.24, 0, {
          type: "lowpass",
          freqStart: 4200,
        });
        spawnTone("sine", 3360 * fScale, 3340 * fScale, 0.28, 0.005, 0.11, 0.015, {
          type: "lowpass",
          freqStart: 4600,
        });
        spawnTone("triangle", 1420 * fScale, 1390 * fScale, 0.16, 0.006, 0.12, 0.12, {
          type: "lowpass",
          freqStart: 2800,
        });
        break;

      case "harp-fifth": {
        // Distant single harp open-fifth harmonic (root + 5th + faint octave overtone)
        dur = 4.2 * dScale;
        const rootHz = 293.66 * fScale; // D4 base
        const fifthHz = rootHz * 1.498;
        spawnTone("triangle", rootHz, rootHz * 0.998, 3.2 * dScale, 0.025, 0.22, 0, {
          type: "lowpass",
          freqStart: 1850 * fScale,
          freqEnd: 560 * fScale,
          q: 1.0,
        });
        spawnTone("sine", rootHz * 2, rootHz * 2, 2.2 * dScale, 0.03, 0.08, 0.02);
        spawnTone("triangle", fifthHz, fifthHz * 0.998, 3.4 * dScale, 0.028, 0.18, 0.34, {
          type: "lowpass",
          freqStart: 2200 * fScale,
          freqEnd: 680 * fScale,
          q: 1.0,
        });
        spawnTone("sine", fifthHz * 2, fifthHz * 2, 2.0 * dScale, 0.03, 0.06, 0.36);
        break;
      }

      case "pebble-eddy": {
        // Soft water-over-pebbles eddy swirl with gentle sub-surface bubbles
        dur = 3.3 * dScale;
        spawnNoise("pink", dur, "bandpass", 640 * fScale, 1020 * fScale, 1.7, 0.85, 0.42, 0);
        const bubbles = 5 + Math.floor(Math.random() * 2);
        for (let i = 0; i < bubbles; i++) {
          const t = randRange(0.2, Math.max(0.4, dur - 0.55));
          const f = randRange(540, 1080) * fScale;
          spawnTone("sine", f, f * randRange(1.22, 1.45), 0.13, 0.014, 0.15, t, {
            type: "lowpass",
            freqStart: 2200,
          });
        }
        break;
      }

      case "banner-snap":
        // Soft cloth billow and crisp-yet-warm banner snap
        dur = 1.65 * dScale;
        spawnNoise("brown", 0.55, "bandpass", 190 * fScale, 280 * fScale, 1.4, 0.08, 0.52, 0);
        spawnNoise("pink", 0.24, "bandpass", 460 * fScale, 220 * fScale, 1.5, 0.015, 0.56, 0.24);
        spawnNoise("brown", 0.95, "bandpass", 240 * fScale, 160 * fScale, 1.8, 0.12, 0.32, 0.42);
        break;

      case "watch-bell":
        // Distant bronze watchman bell tolling once across stone tiers
        dur = 4.8 * dScale;
        [
          { ratio: 1.0, amp: 0.28, decay: 4.5 },
          { ratio: 1.2, amp: 0.14, decay: 3.1 },
          { ratio: 2.0, amp: 0.12, decay: 2.4 },
          { ratio: 2.756, amp: 0.07, decay: 1.6 },
        ].forEach((p) => {
          spawnTone(
            "sine",
            196 * p.ratio * fScale,
            195.4 * p.ratio * fScale,
            p.decay * dScale,
            0.025,
            p.amp,
            0,
            { type: "lowpass", freqStart: 1650 * fScale }
          );
        });
        break;

      case "stone-whistle":
        // High stonework wind whistle through narrow embrasures
        dur = 3.8 * dScale;
        spawnNoise("pink", dur, "bandpass", 540 * fScale, 810 * fScale, 16, 1.3, 0.44, 0);
        spawnTone("sine", 620 * fScale, 735 * fScale, dur * 0.78, 1.15, 0.1, 0.25, {
          type: "lowpass",
          freqStart: 1600,
        });
        break;

      case "crystal-chime": {
        // Whisper-soft crystalline Elven wind-chime harmonic
        dur = 3.6 * dScale;
        const notes = [1046.5, 1479.98, 1975.53];
        notes.forEach((hz, idx) => {
          spawnTone(
            "sine",
            hz * fScale,
            hz * 0.999 * fScale,
            (2.8 - idx * 0.35) * dScale,
            0.04,
            0.16 / (idx + 1),
            idx * 0.26,
            { type: "lowpass", freqStart: 3600 }
          );
        });
        break;
      }

      case "pebble-skitter": {
        // Distant pebble skitter bouncing down stone stairs
        const bounces = 7 + Math.floor(Math.random() * 3);
        let cursor = 0;
        for (let i = 0; i < bounces; i++) {
          const amp = 0.36 * Math.pow(0.84, i);
          const f = randRange(820, 1750) * fScale;
          spawnNoise("white", 0.038, "bandpass", f, f * 0.68, 3.8, 0.004, amp, cursor);
          spawnTone("triangle", randRange(260, 420) * fScale, 180 * fScale, 0.045, 0.004, amp * 0.4, cursor, {
            type: "lowpass",
            freqStart: 1200,
          });
          cursor += randRange(0.08, 0.17) * (1 + i * 0.12);
        }
        dur = Math.max(1.8, cursor + 0.35);
        break;
      }

      case "sub-groan":
        // Ultra-low subterranean cavern groan
        dur = 5.2 * dScale;
        spawnNoise("brown", dur, "lowpass", 105 * fScale, 52 * fScale, 1.3, 1.8, 0.85, 0);
        spawnTone("sawtooth", 48 * fScale, 36 * fScale, dur * 0.92, 1.6, 0.32, 0.15, {
          type: "lowpass",
          freqStart: 145 * fScale,
          freqEnd: 78 * fScale,
          q: 2.0,
        });
        break;

      case "rigging-creak":
        // Moored wooden mast and rope rigging creak
        dur = 2.4 * dScale;
        spawnTone("sawtooth", 162 * fScale, 122 * fScale, 1.05 * dScale, 0.18, 0.18, 0, {
          type: "bandpass",
          freqStart: 420 * fScale,
          freqEnd: 260 * fScale,
          q: 3.0,
        });
        spawnTone("sawtooth", 138 * fScale, 110 * fScale, 1.15 * dScale, 0.22, 0.15, 0.95, {
          type: "bandpass",
          freqStart: 360 * fScale,
          freqEnd: 220 * fScale,
          q: 3.2,
        });
        spawnNoise("brown", dur, "bandpass", 230 * fScale, 165 * fScale, 4.0, 0.35, 0.28, 0);
        break;

      case "dock-slap":
        // Gentle dock piling water-slap and secondary lap
        dur = 1.85 * dScale;
        [0, 0.58].forEach((t, idx) => {
          const amp = idx === 0 ? 1.0 : 0.58;
          spawnTone("sine", 128 * fScale, 64 * fScale, 0.24, 0.012, 0.34 * amp, t);
          spawnNoise("pink", 0.42, "bandpass", 520 * fScale, 240 * fScale, 1.6, 0.025, 0.42 * amp, t);
        });
        break;

      case "anvil-strike":
        // Distant subterranean anvil hammer double-strike
        dur = 2.4 * dScale;
        [0, 0.44].forEach((t, idx) => {
          const mult = idx === 0 ? 1.0 : 0.82;
          spawnTone("sine", 135 * fScale, 72 * fScale, 0.16, 0.005, 0.22 * mult, t);
          [480, 995, 1520].forEach((hz, k) => {
            spawnTone(
              "triangle",
              hz * fScale,
              hz * 0.996 * fScale,
              (1.35 / (k + 1)) * dScale,
              0.005,
              (0.2 * mult) / (k + 1),
              t,
              { type: "lowpass", freqStart: 2200 * fScale }
            );
          });
        });
        break;

      case "quench-hiss":
        // Low hot-iron quench steam hiss tapering into warm boil
        dur = 3.0 * dScale;
        spawnNoise("pink", 1.55 * dScale, "bandpass", 1850 * fScale, 720 * fScale, 1.6, 0.08, 0.46, 0);
        spawnNoise("brown", dur * 0.85, "bandpass", 440 * fScale, 210 * fScale, 1.5, 0.25, 0.38, 0.22);
        break;

      case "volcanic-crack":
        // Distant volcanic ground rumble-crack
        dur = 4.4 * dScale;
        spawnNoise("pink", 0.38, "lowpass", 620 * fScale, 160 * fScale, 1.2, 0.012, 0.58, 0);
        spawnNoise("brown", dur, "lowpass", 145 * fScale, 62 * fScale, 1.3, 0.18, 0.85, 0.04);
        spawnTone("sine", 54 * fScale, 33 * fScale, dur * 0.9, 0.12, 0.48, 0.03);
        break;

      case "chain-clank": {
        // Faint distant iron gate/chain clank
        dur = 2.1 * dScale;
        const hits = [0, 0.24, 0.56];
        hits.forEach((t, idx) => {
          const amp = 0.22 * (1 - idx * 0.2);
          spawnNoise("white", 0.06, "bandpass", 1250 * fScale, 680 * fScale, 3.2, 0.005, amp * 1.1, t);
          [620, 1140, 1780].forEach((hz, k) => {
            spawnTone(
              "triangle",
              hz * fScale,
              hz * 0.99 * fScale,
              0.42 / (k + 1),
              0.005,
              amp / (k + 1),
              t,
              { type: "lowpass", freqStart: 2000 * fScale }
            );
          });
        });
        break;
      }

      case "horse-whinny": {
        // Distant plains horse whinny: descending formant-filtered sawtooth with subtle vocal warble
        dur = 1.65 * dScale;
        const safeDur = Math.max(0.03, 1.25 * dScale);
        const safeAttack = Math.min(0.09, safeDur * 0.85);
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(640 * fScale, now);
        osc.frequency.exponentialRampToValueAtTime(340 * fScale, now + safeDur);

        const vib = ctx.createOscillator();
        vib.type = "sine";
        vib.frequency.value = randRange(11, 14);
        const vibGain = ctx.createGain();
        vibGain.gain.value = 26 * fScale;
        vib.connect(vibGain);
        vibGain.connect(osc.frequency);

        const formant = ctx.createBiquadFilter();
        formant.type = "bandpass";
        formant.frequency.setValueAtTime(1180 * fScale, now);
        formant.frequency.exponentialRampToValueAtTime(720 * fScale, now + safeDur);
        formant.Q.value = 3.2;

        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 1650 * fScale;

        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(0.24, now + safeAttack);
        env.gain.exponentialRampToValueAtTime(0.0001, now + safeDur);

        osc.connect(formant);
        formant.connect(lp);
        lp.connect(env);
        env.connect(ch.input);

        osc.start(now);
        vib.start(now);
        osc.stop(now + safeDur + 0.05);
        vib.stop(now + safeDur + 0.05);

        // Soft distant breathy air onset
        spawnNoise("pink", 0.35 * dScale, "bandpass", 920 * fScale, 540 * fScale, 2.0, 0.04, 0.16, 0);
        break;
      }

      case "fire-crackle": {
        // Warm crackling gate brazier / timber hearth with soft ember bed and gentle pops
        dur = 2.6 * dScale;
        spawnNoise("brown", dur, "lowpass", 320 * fScale, 190 * fScale, 1.1, 0.45, 0.46, 0);
        const pops = 5 + Math.floor(Math.random() * 3);
        for (let i = 0; i < pops; i++) {
          const t = randRange(0.08, Math.max(0.2, dur - 0.25));
          const f = randRange(950, 2100) * fScale;
          spawnNoise("pink", randRange(0.03, 0.065), "bandpass", f, f * 0.62, 2.6, 0.005, randRange(0.2, 0.38), t);
        }
        break;
      }

      case "hardanger-bow": {
        // Faint Hardanger-style bowed open-fifth drone harmonic with warm lowpass bloom
        dur = 4.6 * dScale;
        const rootHz = 293.66 * fScale; // D4
        const fifthHz = rootHz * 1.498; // A4
        spawnTone("sawtooth", rootHz * 0.5, rootHz * 0.502, dur * 0.95, 1.25, 0.2, 0, {
          type: "lowpass",
          freqStart: 480 * fScale,
          freqEnd: 920 * fScale,
          q: 1.3,
        });
        spawnTone("sawtooth", rootHz, rootHz * 1.003, dur * 0.88, 1.35, 0.14, 0.18, {
          type: "lowpass",
          freqStart: 640 * fScale,
          freqEnd: 1180 * fScale,
          q: 1.4,
        });
        spawnTone("triangle", fifthHz, fifthHz * 1.002, dur * 0.82, 1.4, 0.12, 0.32, {
          type: "lowpass",
          freqStart: 950 * fScale,
          freqEnd: 1420 * fScale,
          q: 1.1,
        });
        break;
      }

      case "paddle-dip": {
        // Soft wooden canoe paddle dip into river water with warm swirl and gentle trailing drops
        dur = 2.2 * dScale;
        spawnTone("sine", 148 * fScale, 74 * fScale, 0.32, 0.02, 0.3, 0, {
          type: "lowpass",
          freqStart: 520 * fScale,
        });
        spawnNoise("pink", 1.15 * dScale, "bandpass", 460 * fScale, 240 * fScale, 1.4, 0.14, 0.42, 0.04);
        spawnNoise("brown", 1.35 * dScale, "lowpass", 280 * fScale, 130 * fScale, 1.0, 0.22, 0.36, 0.12);
        for (let i = 0; i < 3; i++) {
          const t = 0.72 + i * randRange(0.24, 0.36);
          const f = randRange(620, 1040) * fScale;
          spawnTone("sine", f, f * 1.28, 0.11, 0.012, 0.12 * (1 - i * 0.2), t, {
            type: "lowpass",
            freqStart: 1900,
          });
        }
        break;
      }
    }

    ch.cleanup(dur);
    return dur;
  }

  private clearVignetteTimer(): void {
    if (this.vignetteTimer !== null) {
      window.clearTimeout(this.vignetteTimer);
      this.vignetteTimer = null;
    }
  }

  private scheduleNextVignette(preserveElapsed = false): void {
    this.clearVignetteTimer();
    if (!this.running || !this.settings.vignettesEnabled || this.settings.muted) return;

    const minMs = Math.max(0.5, this.settings.vignetteIntervalMin) * 60_000;
    const maxMs = Math.max(minMs, this.settings.vignetteIntervalMax * 60_000);
    const nowMs = Date.now();

    if (!preserveElapsed || this.vignetteTargetDelayMs === null) {
      this.vignetteTargetDelayMs = Math.round(randRange(minMs, maxMs));
      if (!preserveElapsed || this.vignetteLastTriggerMs === 0) {
        this.vignetteLastTriggerMs = nowMs;
      }
    }

    const elapsedMs = Math.max(0, nowMs - this.vignetteLastTriggerMs);
    const delayMs = Math.max(5_000, this.vignetteTargetDelayMs - elapsedMs);

    this.vignetteTimer = window.setTimeout(async () => {
      this.vignetteTimer = null;
      if (!this.running || !this.settings.vignettesEnabled || this.settings.muted) return;
      this.vignetteLastTriggerMs = Date.now();
      this.vignetteTargetDelayMs = null;
      await this.playVignette(this.currentVariant);
      this.scheduleNextVignette(false);
    }, delayMs);
  }

  private selectVignetteOverridePath(variantId: VariantId): string | undefined {
    const entry = this.overrides[variantId];
    if (!entry) return undefined;
    const list =
      entry.vignettes && entry.vignettes.length > 0
        ? entry.vignettes
        : entry.vignette
        ? [entry.vignette]
        : [];
    if (list.length === 0) return undefined;
    if (list.length === 1) return list[0];

    const last = this.lastVignetteClipByVariant.get(variantId);
    const pool = last ? list.filter((p) => p !== last) : list;
    const chosen = pool[Math.floor(Math.random() * pool.length)] || list[0];
    this.lastVignetteClipByVariant.set(variantId, chosen);
    return chosen;
  }

  private async playVignette(variantId: VariantId): Promise<void> {
    if (!this.ctx || !this.vignetteBus || !this.sfxDuckGain || !this.sfxWetDuckGain) return;
    const spec: SoundscapeSpec | undefined = SOUNDSCAPES[variantId];
    if (!spec) return;
    const vig: VignetteSpec = spec.vignette;

    this.stopVignette();
    const gen = this.vignetteGen;

    const overridePath = this.selectVignetteOverridePath(variantId);
    const overrideBuf = await this.getOverrideBuffer(overridePath);

    if (gen !== this.vignetteGen) return;
    if (!this.ctx || !this.vignetteBus || !this.sfxDuckGain || !this.sfxWetDuckGain) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const totalDur = overrideBuf ? Math.max(4, overrideBuf.duration) : vig.durationSec;

    this.vignettePlaying = true;
    this.vignetteLastTriggerMs = Date.now();
    this.vignetteTargetDelayMs = null;
    this.callbacks.onVignetteState?.(true, vig.title);

    // Gently duck both dry and wet SFX by ~3 dB while the vignette plays
    holdParam(this.sfxDuckGain.gain, now);
    this.sfxDuckGain.gain.setTargetAtTime(0.7, now, 0.9);
    holdParam(this.sfxWetDuckGain.gain, now);
    this.sfxWetDuckGain.gain.setTargetAtTime(0.7, now, 0.9);

    // Post-fader vignette reverb send: mastered Lyria 4 clips already have lush acoustic space
    if (this.vignetteReverbSend) {
      holdParam(this.vignetteReverbSend.gain, now);
      this.vignetteReverbSend.gain.setTargetAtTime(
        overrideBuf ? 0.2 : vig.reverbSend * 0.72,
        now,
        0.1
      );
    }

    const vigGain = ctx.createGain();
    let lp: BiquadFilterNode | null = null;

    if (overrideBuf) {
      // Mastered Lyria 4 clips already have baked fades + 7500Hz LP; avoid double-processing
      vigGain.gain.setValueAtTime(0.0001, now);
      vigGain.gain.linearRampToValueAtTime(1.0, now + 0.05);
      vigGain.gain.setValueAtTime(1.0, now + Math.max(0.1, totalDur - 0.08));
      vigGain.gain.linearRampToValueAtTime(0.0001, now + totalDur);
      vigGain.connect(this.vignetteBus);
    } else {
      vigGain.gain.setValueAtTime(0.0001, now);
      vigGain.gain.linearRampToValueAtTime(1.0, now + 3.0); // 3s fade-in
      vigGain.gain.setValueAtTime(1.0, now + Math.max(3.2, totalDur - 4.0));
      vigGain.gain.linearRampToValueAtTime(0.0001, now + totalDur); // 4s fade-out

      lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 4600;
      vigGain.connect(lp);
      lp.connect(this.vignetteBus);
    }

    const activeNodes: Array<{ stop: () => void }> = [];

    if (overrideBuf) {
      const src = ctx.createBufferSource();
      src.buffer = overrideBuf;
      src.connect(vigGain);
      src.start(now);
      src.stop(now + totalDur + 0.1);
      activeNodes.push(src);
    } else {
      // Warm soft drone pad
      vig.droneIntervals.forEach((semi, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx === 0 ? "sine" : "triangle";
        osc.frequency.value = midiToHz(vig.rootMidi + semi);
        const g = ctx.createGain();
        g.gain.value = idx === 0 ? 0.16 : 0.08;
        const f = ctx.createBiquadFilter();
        f.type = "lowpass";
        f.frequency.value = 600;
        osc.connect(f);
        f.connect(g);
        g.connect(vigGain);
        osc.start(now);
        osc.stop(now + totalDur + 0.1);
        activeNodes.push(osc);
      });

      // Melodic phrase in the realm's scale & acoustic-style voice
      let cursor = 1.6;
      for (const [degree, beats] of vig.motif) {
        if (cursor >= totalDur - 2.6) break;
        const noteDur = beats * vig.tempoSec;
        const octaveShift = degree < 0 ? -12 : Math.floor(degree / vig.scale.length) * 12;
        const idx = ((degree % vig.scale.length) + vig.scale.length) % vig.scale.length;
        const hz = midiToHz(vig.rootMidi + vig.scale[idx] + octaveShift);
        this.spawnVignetteNote(ctx, vigGain, vig.voice, hz, now + cursor, noteDur, activeNodes);
        cursor += noteDur * 0.96;
      }
    }

    const doneTimer = window.setTimeout(() => {
      if (gen === this.vignetteGen) {
        this.stopVignette();
      }
    }, Math.ceil((totalDur + 0.25) * 1000));

    this.vignetteStopFn = () => {
      window.clearTimeout(doneTimer);
      const t = ctx.currentTime;
      try {
        holdParam(vigGain.gain, t);
        vigGain.gain.linearRampToValueAtTime(0.0001, t + 0.8);
      } catch {
        // ignore
      }
      window.setTimeout(() => {
        activeNodes.forEach((n) => {
          try {
            n.stop();
          } catch {
            // ignore
          }
        });
        try {
          vigGain.disconnect();
          lp?.disconnect();
        } catch {
          // ignore
        }
      }, 950);
    };
  }

  private spawnVignetteNote(
    ctx: AudioContext,
    dest: AudioNode,
    voice: VignetteSpec["voice"],
    hz: number,
    startTime: number,
    dur: number,
    tracker: Array<{ stop: () => void }>
  ): void {
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";

    if (voice === "harp") {
      const osc1 = ctx.createOscillator();
      osc1.type = "triangle";
      osc1.frequency.value = hz;
      const osc2 = ctx.createOscillator();
      osc2.type = "sine";
      osc2.frequency.value = hz * 2;
      const g2 = ctx.createGain();
      g2.gain.value = 0.22;

      filter.frequency.setValueAtTime(Math.min(3600, hz * 5), startTime);
      filter.frequency.exponentialRampToValueAtTime(Math.max(300, hz * 1.4), startTime + dur);

      env.gain.linearRampToValueAtTime(0.24, startTime + 0.025);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur + 0.6);

      osc1.connect(filter);
      osc2.connect(g2);
      g2.connect(filter);
      filter.connect(env);
      env.connect(dest);

      osc1.start(startTime);
      osc2.start(startTime);
      osc1.stop(startTime + dur + 0.65);
      osc2.stop(startTime + dur + 0.65);
      tracker.push(osc1, osc2);
    } else if (voice === "flute") {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = hz;
      const vib = ctx.createOscillator();
      vib.frequency.value = 4.6;
      const vibG = ctx.createGain();
      vibG.gain.value = hz * 0.008;
      vib.connect(vibG);
      vibG.connect(osc.frequency);

      filter.frequency.value = 2600;
      env.gain.linearRampToValueAtTime(0.2, startTime + Math.min(0.22, dur * 0.3));
      env.gain.setValueAtTime(0.18, startTime + Math.max(0.25, dur * 0.72));
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur + 0.25);

      osc.connect(filter);
      filter.connect(env);
      env.connect(dest);
      osc.start(startTime);
      vib.start(startTime);
      osc.stop(startTime + dur + 0.3);
      vib.stop(startTime + dur + 0.3);
      tracker.push(osc, vib);
    } else if (voice === "cello") {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = hz * 0.5;
      filter.frequency.value = 950;
      filter.Q.value = 1.4;

      env.gain.linearRampToValueAtTime(0.18, startTime + Math.min(0.4, dur * 0.35));
      env.gain.setValueAtTime(0.16, startTime + Math.max(0.45, dur * 0.75));
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur + 0.35);

      osc.connect(filter);
      filter.connect(env);
      env.connect(dest);
      osc.start(startTime);
      osc.stop(startTime + dur + 0.4);
      tracker.push(osc);
    } else if (voice === "brass") {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = hz * 0.5;
      filter.frequency.setValueAtTime(360, startTime);
      filter.frequency.linearRampToValueAtTime(1150, startTime + dur * 0.45);
      filter.frequency.linearRampToValueAtTime(420, startTime + dur);

      env.gain.linearRampToValueAtTime(0.16, startTime + Math.min(0.48, dur * 0.4));
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur + 0.4);

      osc.connect(filter);
      filter.connect(env);
      env.connect(dest);
      osc.start(startTime);
      osc.stop(startTime + dur + 0.45);
      tracker.push(osc);
    } else {
      // Crystalline Elven bells
      const osc1 = ctx.createOscillator();
      osc1.type = "sine";
      osc1.frequency.value = hz;
      const osc2 = ctx.createOscillator();
      osc2.type = "sine";
      osc2.frequency.value = hz * 2.756;
      const g2 = ctx.createGain();
      g2.gain.value = 0.16;

      filter.frequency.value = 3800;
      env.gain.linearRampToValueAtTime(0.2, startTime + 0.035);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur + 1.1);

      osc1.connect(filter);
      osc2.connect(g2);
      g2.connect(filter);
      filter.connect(env);
      env.connect(dest);
      osc1.start(startTime);
      osc2.start(startTime);
      osc1.stop(startTime + dur + 1.15);
      osc2.stop(startTime + dur + 1.15);
      tracker.push(osc1, osc2);
    }
  }
}
