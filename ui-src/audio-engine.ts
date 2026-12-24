import {
  SOUNDSCAPES,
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
  stop: () => void;
}

function randRange(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo);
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

export class MiddleEarthAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private bedBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private sfxDuckGain: GainNode | null = null;
  private vignetteBus: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbReturn: GainNode | null = null;

  private pinkBuffer: AudioBuffer | null = null;
  private brownBuffer: AudioBuffer | null = null;
  private whiteBuffer: AudioBuffer | null = null;
  private decodedCache = new Map<string, AudioBuffer>();
  private loadingClips = new Map<string, Promise<AudioBuffer | null>>();

  private running = false;
  private currentVariant: VariantId = "shire-dark";
  private activeBed: ActiveBed | null = null;
  private sfxTimers = new Map<string, number>();
  private lastSfxFiredAt = new Map<string, number>();
  private activeSfxCount = 0;
  private vignetteTimer: number | null = null;
  private vignettePlaying = false;
  private vignetteStopFn: (() => void) | null = null;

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

  public isVignettePlaying(): boolean {
    return this.vignettePlaying;
  }

  public getCurrentVariant(): VariantId {
    return this.currentVariant;
  }

  public setOverrides(overrides: OverridesMap): void {
    this.overrides = overrides || {};
  }

  public updateSettings(next: Partial<MixerSettings>): void {
    const prevVigEnabled = this.settings.vignettesEnabled;
    this.settings = { ...this.settings, ...next };
    this.applyGains();

    if (this.running) {
      if (this.settings.vignettesEnabled && !prevVigEnabled) {
        this.scheduleNextVignette();
      } else if (!this.settings.vignettesEnabled && prevVigEnabled) {
        this.clearVignetteTimer();
      }
    }
  }

  public async start(variantId?: VariantId): Promise<void> {
    if (variantId) {
      this.currentVariant = variantId;
    }
    this.ensureContext();
    if (!this.ctx) return;

    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }

    if (!this.running) {
      this.running = true;
      this.callbacks.onRunningChanged?.(true);
      this.applyGains();
      await this.startBedForVariant(this.currentVariant, 2.5);
      this.startSfxSchedulers(this.currentVariant);
      this.scheduleNextVignette();
    } else if (variantId) {
      await this.setVariant(variantId);
    }
  }

  public stop(): void {
    if (!this.running) return;
    this.running = false;
    this.clearSfxTimers();
    this.clearVignetteTimer();
    this.stopVignette();
    this.fadeOutBed(0.8);
    this.callbacks.onRunningChanged?.(false);
  }

  public async setVariant(variantId: VariantId): Promise<void> {
    if (variantId === this.currentVariant && this.running && this.activeBed) {
      return;
    }
    this.currentVariant = variantId;
    if (!this.running || !this.ctx) return;

    // 4-second smooth crossfade between realms / day-night
    this.clearSfxTimers();
    this.stopVignette();
    await this.startBedForVariant(variantId, 4.0);
    this.startSfxSchedulers(variantId);
    this.scheduleNextVignette();
  }

  public async previewSfx(soundId: string): Promise<void> {
    const spec = SOUNDSCAPES[this.currentVariant];
    const sfx = spec?.sfx.find((s) => s.id === soundId);
    if (!sfx) return;

    if (!this.ctx) {
      this.ensureContext();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    this.applyGains();
    await this.playSfx(spec.variantId, sfx, true);
  }

  public async triggerVignetteNow(): Promise<void> {
    if (!this.ctx) {
      this.ensureContext();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    this.applyGains();
    this.stopVignette();
    await this.playVignette(this.currentVariant);
  }

  private ensureContext(): void {
    if (this.ctx) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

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

    // Buses
    this.bedBus = ctx.createGain();
    this.bedBus.connect(comp);

    this.sfxBus = ctx.createGain();
    this.sfxDuckGain = ctx.createGain();
    this.sfxDuckGain.gain.value = 1.0;
    this.sfxBus.connect(this.sfxDuckGain);
    this.sfxDuckGain.connect(comp);

    this.vignetteBus = ctx.createGain();
    this.vignetteBus.connect(comp);

    // Algorithmic stereo convolution reverb
    const convolver = ctx.createConvolver();
    convolver.buffer = this.buildStereoReverbIR(ctx, 2.8, 2.6);
    const revReturn = ctx.createGain();
    revReturn.gain.value = 0.42;
    const revFilter = ctx.createBiquadFilter();
    revFilter.type = "lowpass";
    revFilter.frequency.value = 3800;
    convolver.connect(revFilter);
    revFilter.connect(revReturn);
    revReturn.connect(comp);
    this.reverbNode = convolver;
    this.reverbReturn = revReturn;

    // Pre-generate seamless noise buffers (6s each)
    this.whiteBuffer = this.buildNoiseBuffer(ctx, 6.0, "white");
    this.pinkBuffer = this.buildNoiseBuffer(ctx, 6.0, "pink");
    this.brownBuffer = this.buildNoiseBuffer(ctx, 6.0, "brown");
  }

  private buildNoiseBuffer(ctx: AudioContext, seconds: number, kind: "white" | "pink" | "brown"): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      if (kind === "white") {
        for (let i = 0; i < length; i++) {
          data[i] = Math.random() * 2 - 1;
        }
      } else if (kind === "pink") {
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
          b6 = white * 0.115926;
        }
      } else {
        let last = 0;
        for (let i = 0; i < length; i++) {
          const white = Math.random() * 2 - 1;
          last = (last + 0.02 * white) / 1.02;
          data[i] = last * 3.0;
        }
      }

      // Smooth loop seam (last 2048 samples crossfaded into start)
      const fadeLen = Math.min(2048, Math.floor(length / 8));
      for (let i = 0; i < fadeLen; i++) {
        const t = i / fadeLen;
        data[i] = data[i] * t + data[length - fadeLen + i] * (1 - t);
      }
    }
    return buffer;
  }

  private buildStereoReverbIR(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const ir = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        // Soft early diffusion ramp to avoid metallic slapback
        const attack = Math.min(1, i / (ctx.sampleRate * 0.03));
        data[i] = (Math.random() * 2 - 1) * env * attack * 0.45;
      }
    }
    return ir;
  }

  private applyGains(): void {
    if (!this.ctx || !this.masterGain || !this.bedBus || !this.sfxBus || !this.vignetteBus) return;
    const now = this.ctx.currentTime;

    // Quadratic taper + -10 dB nominal headroom so 25% master is genuinely faint & subtle
    const m = this.settings.muted ? 0 : Math.pow(Math.max(0, Math.min(1, this.settings.masterVolume)), 1.65) * 0.42;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(m, now, 0.08);

    this.bedBus.gain.setTargetAtTime(Math.max(0, Math.min(1, this.settings.bedVolume)) * 0.72, now, 0.08);
    this.sfxBus.gain.setTargetAtTime(Math.max(0, Math.min(1, this.settings.sfxVolume)) * 0.85, now, 0.08);
    this.vignetteBus.gain.setTargetAtTime(Math.max(0, Math.min(1, this.settings.vignetteVolume)) * 0.58, now, 0.08);
  }

  private async getOverrideBuffer(clipPath: string | undefined): Promise<AudioBuffer | null> {
    if (!clipPath || !this.ctx || !this.callbacks.loadOverrideClip) return null;
    if (this.decodedCache.has(clipPath)) {
      return this.decodedCache.get(clipPath)!;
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
    try {
      old.gainNode.gain.cancelScheduledValues(now);
      old.gainNode.gain.setValueAtTime(old.gainNode.gain.value, now);
      old.gainNode.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
    } catch {
      // ignore
    }
    window.setTimeout(() => {
      try {
        old.stop();
      } catch {
        // ignore
      }
    }, Math.ceil((fadeSec + 0.15) * 1000));
  }

  private async startBedForVariant(variantId: VariantId, crossfadeSec: number): Promise<void> {
    if (!this.ctx || !this.bedBus) return;
    const spec = SOUNDSCAPES[variantId];
    if (!spec) return;

    this.fadeOutBed(crossfadeSec);

    const overridePath = this.overrides[variantId]?.bed;
    const overrideBuf = await this.getOverrideBuffer(overridePath);

    // Guard against variant changing while async decode was in flight
    if (!this.running || this.currentVariant !== variantId || !this.ctx || !this.bedBus) {
      return;
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const bedGain = ctx.createGain();
    bedGain.gain.setValueAtTime(0.0001, now);
    bedGain.gain.linearRampToValueAtTime(spec.bed.gain, now + crossfadeSec);

    // Soft realism lowpass ceiling
    const ceiling = ctx.createBiquadFilter();
    ceiling.type = "lowpass";
    ceiling.frequency.value = Math.min(6200, overrideBuf ? 5800 : spec.bed.lowpassHz);

    ceiling.connect(bedGain);
    bedGain.connect(this.bedBus);

    let revSend: GainNode | null = null;
    if (this.reverbNode && spec.bed.reverbSend > 0) {
      revSend = ctx.createGain();
      revSend.gain.value = spec.bed.reverbSend * 0.35;
      bedGain.connect(revSend);
      revSend.connect(this.reverbNode);
    }

    if (overrideBuf) {
      const src = ctx.createBufferSource();
      src.buffer = overrideBuf;
      src.loop = true;
      src.connect(ceiling);
      src.start(now);
      this.activeBed = {
        gainNode: bedGain,
        stop: () => {
          try {
            src.stop();
            src.disconnect();
            bedGain.disconnect();
            revSend?.disconnect();
          } catch {
            // ignore
          }
        },
      };
      return;
    }

    // Procedural noise air bed with slow resonant LFO breathing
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

    const bpMix = ctx.createGain();
    bpMix.gain.value = 0.55;
    const directMix = ctx.createGain();
    directMix.gain.value = 0.55;

    noiseSrc.connect(bp);
    bp.connect(bpMix);
    bpMix.connect(ceiling);

    noiseSrc.connect(directMix);
    directMix.connect(ceiling);

    noiseSrc.start(now);
    lfo.start(now);

    this.activeBed = {
      gainNode: bedGain,
      stop: () => {
        try {
          noiseSrc.stop();
          lfo.stop();
          noiseSrc.disconnect();
          lfo.disconnect();
          bedGain.disconnect();
          revSend?.disconnect();
        } catch {
          // ignore
        }
      },
    };
  }

  private clearSfxTimers(): void {
    for (const id of this.sfxTimers.values()) {
      window.clearTimeout(id);
    }
    this.sfxTimers.clear();
  }

  private startSfxSchedulers(variantId: VariantId): void {
    this.clearSfxTimers();
    const spec = SOUNDSCAPES[variantId];
    if (!spec) return;

    spec.sfx.forEach((sfx, index) => {
      // Stagger initial appearances naturally so the realm comes alive softly
      const initialDelaySec = randRange(1.5 + index * 1.4, Math.min(sfx.maxSec, 6 + index * 2.6));
      const schedule = (delaySec: number) => {
        const timerId = window.setTimeout(async () => {
          if (!this.running || this.currentVariant !== variantId) return;
          const nowMs = Date.now();
          const lastAt = this.lastSfxFiredAt.get(sfx.id) || 0;
          const cooledDown = nowMs - lastAt >= sfx.cooldownSec * 1000;
          // Allow 2–3 natural overlaps without clutter
          if (cooledDown && this.activeSfxCount < 3 && !this.settings.muted) {
            this.lastSfxFiredAt.set(sfx.id, nowMs);
            await this.playSfx(variantId, sfx, false);
          }
          if (this.running && this.currentVariant === variantId) {
            schedule(randRange(sfx.minSec, sfx.maxSec));
          }
        }, Math.round(delaySec * 1000));
        this.sfxTimers.set(sfx.id, timerId);
      };
      schedule(initialDelaySec);
    });
  }

  private createSfxChannel(panRange: number, lowpassHz: number, reverbSendAmt: number): {
    input: GainNode;
    clipGain: GainNode;
    cleanup: (afterSec: number) => void;
  } {
    const ctx = this.ctx!;
    const input = ctx.createGain();
    const panner = ctx.createStereoPanner();
    panner.pan.value = randRange(-panRange, panRange);

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = Math.min(6200, lowpassHz * randRange(0.9, 1.1));

    const clipGain = ctx.createGain();
    input.connect(panner);
    panner.connect(lp);
    lp.connect(clipGain);
    clipGain.connect(this.sfxBus!);

    let revSend: GainNode | null = null;
    if (this.reverbNode && reverbSendAmt > 0) {
      revSend = ctx.createGain();
      revSend.gain.value = reverbSendAmt * 0.55;
      clipGain.connect(revSend);
      revSend.connect(this.reverbNode);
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

    const overridePath = this.overrides[variantId]?.sfx?.[sfx.id];
    const overrideBuf = await this.getOverrideBuffer(overridePath);

    if (!this.ctx || !this.sfxBus) return;
    if (!isPreview && (!this.running || this.currentVariant !== variantId)) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const gainScale = sfx.gain * (isPreview ? 1.25 : randRange(0.75, 1.05));
    const freqScale = (sfx.freqScale ?? 1.0) * randRange(0.92, 1.08);
    const durScale = (sfx.durationScale ?? 1.0) * randRange(0.88, 1.15);

    this.activeSfxCount++;
    let totalDurSec = 2.4;

    if (overrideBuf) {
      totalDurSec = overrideBuf.duration;
      const ch = this.createSfxChannel(0.4, 6200, sfx.reverbSend);
      ch.clipGain.gain.setValueAtTime(0.0001, now);
      ch.clipGain.gain.linearRampToValueAtTime(gainScale, now + 0.08);
      ch.clipGain.gain.setValueAtTime(gainScale, now + Math.max(0.1, totalDurSec - 0.15));
      ch.clipGain.gain.linearRampToValueAtTime(0.0001, now + totalDurSec);

      const src = ctx.createBufferSource();
      src.buffer = overrideBuf;
      src.playbackRate.value = randRange(0.96, 1.04);
      src.connect(ch.input);
      src.start(now);
      ch.cleanup(totalDurSec);
    } else {
      totalDurSec = this.synthesizeSfx(sfx, gainScale, freqScale, durScale);
    }

    this.callbacks.onSfxFired?.(sfx.id, Math.max(700, Math.round(totalDurSec * 1000)));
    window.setTimeout(() => {
      this.activeSfxCount = Math.max(0, this.activeSfxCount - 1);
    }, Math.ceil(totalDurSec * 1000));
  }

  private synthesizeSfx(sfx: SfxSpec, gain: number, fScale: number, dScale: number): number {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const ch = this.createSfxChannel(0.4, 6000, sfx.reverbSend);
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
      const src = ctx.createBufferSource();
      src.buffer = kind === "brown" ? this.brownBuffer : kind === "pink" ? this.pinkBuffer : this.whiteBuffer;
      src.loop = true;

      const f = ctx.createBiquadFilter();
      f.type = filterType;
      f.Q.value = q;
      f.frequency.setValueAtTime(Math.max(30, freqStart), now + offset);
      f.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), now + offset + dur);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now + offset);
      env.gain.linearRampToValueAtTime(peak, now + offset + attack);
      env.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);

      src.connect(f);
      f.connect(env);
      env.connect(ch.input);
      src.start(now + offset, randRange(0, 3.0));
      src.stop(now + offset + dur + 0.05);
    };

    const spawnTone = (
      type: OscillatorType,
      fStart: number,
      fEnd: number,
      dur: number,
      attack: number,
      peak: number,
      offset = 0
    ) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(25, fStart), now + offset);
      if (fEnd !== fStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(25, fEnd), now + offset + dur);
      }
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now + offset);
      env.gain.linearRampToValueAtTime(peak, now + offset + attack);
      env.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(env);
      env.connect(ch.input);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.05);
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
          spawnTone("sine", randRange(700, 1300) * fScale, randRange(1100, 1800) * fScale, 0.11, 0.015, 0.16, t);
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
        const chirps = 4 + Math.floor(Math.random() * 3);
        dur = chirps * 0.36 + 0.3;
        const f = 3650 * fScale;
        for (let i = 0; i < chirps; i++) {
          const t = i * 0.35;
          spawnTone("sine", f, f * 1.01, 0.11, 0.012, 0.22, t);
          spawnTone("sine", f * 0.99, f, 0.09, 0.01, 0.16, t + 0.13);
        }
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
          spawnNoise("white", 0.045, "bandpass", randRange(1800, 3800) * fScale, 1200, 2.5, 0.004, randRange(0.28, 0.55), t);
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
        dur = 1.65 * dScale;
        spawnTone("sawtooth", 145 * fScale, 108 * fScale, dur, 0.25, 0.18, 0);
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
          spawnTone("sine", base * mult, base * mult, 2.2 - idx * 0.4, 0.03, 0.22 / (idx + 1), idx * 0.22);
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
          spawnTone("sine", 246 * ratio * fScale, 245 * ratio * fScale, 4.2 / (idx + 1), 0.02, 0.32 / (idx + 1), 0);
        });
        break;

      case "torch":
        dur = 2.6 * dScale;
        spawnNoise("brown", dur, "bandpass", 280 * fScale, 460 * fScale, 1.2, 0.45, 0.55);
        spawnNoise("pink", dur * 0.6, "bandpass", 1200 * fScale, 850 * fScale, 2.0, 0.2, 0.25, 0.3);
        break;

      case "horn":
        dur = 4.4 * dScale;
        spawnTone("sawtooth", 146.8 * fScale, 148.5 * fScale, dur, 0.9, 0.22, 0);
        spawnTone("triangle", 220 * fScale, 222 * fScale, dur * 0.9, 1.0, 0.16, 0.15);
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
        dur = 3.8 * dScale;
        const freqs = [587.3, 880, 1174.6, 1480];
        freqs.forEach((hz, i) => {
          spawnTone("sine", hz * fScale, hz * 1.006 * fScale, 2.8, 0.9, 0.12, i * 0.22);
        });
        break;
      }

      case "pebble": {
        const hits = 5 + Math.floor(Math.random() * 4);
        dur = 1.6;
        for (let i = 0; i < hits; i++) {
          const t = i * randRange(0.08, 0.19);
          spawnNoise("white", 0.04, "bandpass", randRange(900, 2200) * fScale, 700, 3.5, 0.004, 0.42 * (1 - i / (hits + 2)), t);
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
            spawnTone("triangle", hz * fScale, hz * 0.995 * fScale, 1.4 / (k + 1), 0.005, 0.24 / (k + 1), t);
          });
        }
        break;
      }

      case "crow":
        dur = 1.5;
        [0, 0.42].forEach((t) => {
          spawnTone("sawtooth", 760 * fScale, 590 * fScale, 0.26, 0.03, 0.16, t);
          spawnNoise("pink", 0.26, "bandpass", 1150 * fScale, 820 * fScale, 3.0, 0.02, 0.22, t);
        });
        break;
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

  private scheduleNextVignette(): void {
    this.clearVignetteTimer();
    if (!this.running || !this.settings.vignettesEnabled) return;

    const minMs = Math.max(0.5, this.settings.vignetteIntervalMin) * 60_000;
    const maxMs = Math.max(minMs, this.settings.vignetteIntervalMax * 60_000);
    const delayMs = Math.round(randRange(minMs, maxMs));

    this.vignetteTimer = window.setTimeout(async () => {
      this.vignetteTimer = null;
      if (!this.running || !this.settings.vignettesEnabled) return;
      if (!this.settings.muted) {
        await this.playVignette(this.currentVariant);
      }
      this.scheduleNextVignette();
    }, delayMs);
  }

  private stopVignette(): void {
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
    if (this.ctx && this.sfxDuckGain) {
      this.sfxDuckGain.gain.setTargetAtTime(1.0, this.ctx.currentTime, 0.6);
    }
  }

  private async playVignette(variantId: VariantId): Promise<void> {
    if (!this.ctx || !this.vignetteBus || !this.sfxDuckGain) return;
    const spec: SoundscapeSpec | undefined = SOUNDSCAPES[variantId];
    if (!spec) return;
    const vig: VignetteSpec = spec.vignette;

    const overridePath = this.overrides[variantId]?.vignette;
    const overrideBuf = await this.getOverrideBuffer(overridePath);

    if (!this.ctx || !this.vignetteBus || !this.sfxDuckGain) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const totalDur = overrideBuf ? Math.max(8, overrideBuf.duration) : vig.durationSec;

    this.vignettePlaying = true;
    this.callbacks.onVignetteState?.(true, vig.title);

    // Gently duck SFX by ~3 dB while the vignette plays
    this.sfxDuckGain.gain.cancelScheduledValues(now);
    this.sfxDuckGain.gain.setTargetAtTime(0.7, now, 0.9);

    const vigGain = ctx.createGain();
    vigGain.gain.setValueAtTime(0.0001, now);
    vigGain.gain.linearRampToValueAtTime(1.0, now + 3.0); // 3s fade-in
    vigGain.gain.setValueAtTime(1.0, now + Math.max(3.2, totalDur - 4.0));
    vigGain.gain.linearRampToValueAtTime(0.0001, now + totalDur); // 4s fade-out

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 4600;
    vigGain.connect(lp);
    lp.connect(this.vignetteBus);

    let revSend: GainNode | null = null;
    if (this.reverbNode) {
      revSend = ctx.createGain();
      revSend.gain.value = vig.reverbSend * 0.72;
      lp.connect(revSend);
      revSend.connect(this.reverbNode);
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
      this.stopVignette();
    }, Math.ceil((totalDur + 0.25) * 1000));

    this.vignetteStopFn = () => {
      window.clearTimeout(doneTimer);
      const t = ctx.currentTime;
      try {
        vigGain.gain.cancelScheduledValues(t);
        vigGain.gain.setTargetAtTime(0.0001, t, 0.25);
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
          lp.disconnect();
          revSend?.disconnect();
        } catch {
          // ignore
        }
      }, 900);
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
