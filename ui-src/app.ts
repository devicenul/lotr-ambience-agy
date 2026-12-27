import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import {
  MiddleEarthAudioEngine,
  type AudioClipData,
  type OverridesMap,
} from "./audio-engine";
import {
  REALM_LIST,
  SOUNDSCAPES,
  type RealmId,
  type VariantId,
} from "./soundscapes";

interface Prefs {
  mode: "auto" | "manual";
  manualRealm: RealmId;
  dayNightOverride: "auto" | "light" | "dark";
  masterVolume: number;
  bedVolume: number;
  sfxVolume: number;
  vignetteVolume: number;
  vignettesEnabled: boolean;
  vignetteIntervalMin: number;
  vignetteIntervalMax: number;
  muted: boolean;
  updateCheckIntervalHours: 0 | 12 | 24;
}

interface UpdateStatus {
  installedVersion: string;
  latestTag: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  assetAvailable?: boolean;
  releaseUrl: string | null;
  publishedAt: string | null;
  assetUrl: string | null;
  assetSize: number | null;
  lastCheckedEpoch: number | null;
  lastError: string | null;
  reloadRequired: boolean;
  lastPulledVersion: string | null;
  checking?: boolean;
  pulling?: boolean;
}

interface ResolvedState {
  variantId: VariantId;
  realm: RealmId;
  realmName: string;
  darkOnly: boolean;
  mode: "light" | "dark";
  source: "rotator" | "manual";
  syncedWithRotator: boolean;
}

interface RotatorSlot {
  realm: RealmId;
  variantId: VariantId;
  mode: "light" | "dark";
  sourceLabel?: string;
}

interface ServerPayload {
  prefs: Prefs;
  resolved: ResolvedState;
  rotator: {
    available: boolean;
    dark: RotatorSlot | null;
    light: RotatorSlot | null;
    lastRotatedAt?: string | null;
    stepCounter?: number | null;
    linkedMode?: boolean;
    paused?: boolean;
  };
  overrides: OverridesMap;
  updates?: UpdateStatus;
  serverTimeEpoch?: number;
}

interface CadencePreset {
  id: "rare" | "occasional" | "frequent";
  label: string;
  min: number;
  max: number;
}

const CADENCE_PRESETS: CadencePreset[] = [
  { id: "rare", label: "Rare", min: 6.0, max: 12.0 },
  { id: "occasional", label: "Occasional", min: 4.0, max: 8.0 },
  { id: "frequent", label: "Frequent", min: 2.0, max: 4.0 },
];

const DEFAULT_PREFS: Prefs = {
  mode: "auto",
  manualRealm: "shire",
  dayNightOverride: "auto",
  masterVolume: 0.25,
  bedVolume: 0.65,
  sfxVolume: 0.75,
  vignetteVolume: 0.6,
  vignettesEnabled: true,
  vignetteIntervalMin: 4.0,
  vignetteIntervalMax: 8.0,
  muted: false,
  updateCheckIntervalHours: 12,
};

let hostTheme: "light" | "dark" = "dark";
let state: ServerPayload = {
  prefs: { ...DEFAULT_PREFS },
  resolved: {
    variantId: "shire-dark",
    realm: "shire",
    realmName: "The Shire",
    darkOnly: false,
    mode: "dark",
    source: "manual",
    syncedWithRotator: false,
  },
  rotator: { available: false, dark: null, light: null },
  overrides: {},
};

const firingSfxTimers = new Map<string, number>();
let saveDebounceTimer: number | null = null;
let pendingPatch: Partial<Prefs> = {};
let pollTimer: number | null = null;
let vignettePlayingTitle: string | null = null;
let dimmed = false;
let updateBusy: "checking" | "pulling" | null = null;
let updateActionError: string | null = null;

// State diffing & active-slider protection
let lastRenderFingerprint = "";
let isSliderDragging = false;
let pendingRenderAfterSlider = false;
let latestRequestSeq = 0;

const app = new App({ name: "Middle-earth Ambience", version: "1.2.0" }, {});

const engine = new MiddleEarthAudioEngine({
  onSfxFired: (soundId, durationMs) => {
    const prev = firingSfxTimers.get(soundId);
    if (prev !== undefined) window.clearTimeout(prev);

    const pill = document.querySelector<HTMLElement>(`[data-sfx-id="${soundId}"]`);
    pill?.classList.add("firing");

    const t = window.setTimeout(() => {
      firingSfxTimers.delete(soundId);
      const el = document.querySelector<HTMLElement>(`[data-sfx-id="${soundId}"]`);
      el?.classList.remove("firing");
    }, Math.min(3500, Math.max(900, durationMs)));
    firingSfxTimers.set(soundId, t);
  },
  onVignetteState: (playing, title) => {
    vignettePlayingTitle = playing ? title || "Playing" : null;
    updateVignetteButton();
  },
  onRunningChanged: () => {
    scheduleRender(true);
  },
  loadOverrideClip: async (clipPath: string): Promise<AudioClipData | null> => {
    try {
      const res = await app.callServerTool({
        name: "app_get_audio_clip",
        arguments: { clipPath },
      });
      const sc = res.structuredContent as AudioClipData | undefined;
      return sc && sc.base64 ? sc : null;
    } catch {
      return null;
    }
  },
});

function endSliderInteraction(): void {
  if (!isSliderDragging) return;
  isSliderDragging = false;
  if (pendingRenderAfterSlider) {
    scheduleRender(true);
  }
}

window.addEventListener("pointerup", endSliderInteraction);
window.addEventListener("pointercancel", endSliderInteraction);
window.addEventListener("blur", endSliderInteraction);

function computeRenderFingerprint(): string {
  return JSON.stringify({
    prefs: state.prefs,
    resolved: state.resolved,
    rotator: {
      available: state.rotator.available,
      darkId: state.rotator.dark?.variantId ?? null,
      darkLabel: state.rotator.dark?.sourceLabel ?? null,
      lightId: state.rotator.light?.variantId ?? null,
      lightLabel: state.rotator.light?.sourceLabel ?? null,
    },
    overrides: state.overrides,
    updates: state.updates ?? null,
    updateBusy,
    updateActionError,
    running: engine.isRunning(),
    dimmed,
  });
}

function scheduleRender(force = false): void {
  const fp = computeRenderFingerprint();
  if (!force && fp === lastRenderFingerprint) {
    return;
  }
  if (!force && isSliderDragging) {
    pendingRenderAfterSlider = true;
    return;
  }
  pendingRenderAfterSlider = false;
  lastRenderFingerprint = fp;
  render();
}

function resolveLocalVariant(payload: ServerPayload): ResolvedState {
  const prefs = payload.prefs;
  const effectiveMode: "light" | "dark" =
    prefs.dayNightOverride === "auto" ? hostTheme : prefs.dayNightOverride;

  let realm: RealmId = prefs.manualRealm;
  let source: "rotator" | "manual" = "manual";
  let synced = false;
  let forcedVariantId: VariantId | null = null;

  if (prefs.mode === "auto" && payload.rotator?.available) {
    const slot = payload.rotator[effectiveMode] || payload.rotator.dark || payload.rotator.light;
    if (slot) {
      realm = slot.realm;
      source = "rotator";
      synced = true;
      // Honor slot.variantId directly in Linked Mode when dayNightOverride is "auto"
      if (prefs.dayNightOverride === "auto" && slot.variantId && SOUNDSCAPES[slot.variantId]) {
        forcedVariantId = slot.variantId;
      }
    }
  }

  const meta = REALM_LIST.find((r) => r.id === realm) || REALM_LIST[1];
  const variantId: VariantId =
    forcedVariantId ||
    ((`${meta.id}-${meta.darkOnly ? "dark" : effectiveMode}`) as VariantId);
  const validVariantId: VariantId = SOUNDSCAPES[variantId] ? variantId : "shire-dark";
  const finalMode: "light" | "dark" = validVariantId.endsWith("-light") ? "light" : "dark";

  return {
    variantId: validVariantId,
    realm: meta.id,
    realmName: meta.name,
    darkOnly: meta.darkOnly,
    mode: finalMode,
    source,
    syncedWithRotator: synced,
  };
}

function syncUiTheme(): void {
  const effectiveMode: "dark" | "light" =
    state.resolved?.mode === "light"
      ? "light"
      : state.resolved?.mode === "dark"
        ? "dark"
        : hostTheme;
  applyDocumentTheme(effectiveMode);
  document.documentElement.dataset.theme = effectiveMode;
  if (effectiveMode !== hostTheme) {
    document.documentElement.dataset.themeOverride = "true";
  } else {
    delete document.documentElement.dataset.themeOverride;
  }
}

function applyServerPayload(payload: ServerPayload | undefined, shouldRender = true): void {
  if (!payload || !payload.prefs) return;
  state = {
    ...payload,
    resolved: resolveLocalVariant(payload),
  };
  syncUiTheme();

  engine.setOverrides(state.overrides || {});
  engine.updateSettings({
    masterVolume: state.prefs.masterVolume,
    bedVolume: state.prefs.bedVolume,
    sfxVolume: state.prefs.sfxVolume,
    vignetteVolume: state.prefs.vignetteVolume,
    vignettesEnabled: state.prefs.vignettesEnabled,
    vignetteIntervalMin: state.prefs.vignetteIntervalMin,
    vignetteIntervalMax: state.prefs.vignetteIntervalMax,
    muted: state.prefs.muted,
  });

  void engine.setVariant(state.resolved.variantId);

  if (shouldRender) {
    scheduleRender(false);
  }
}

async function fetchState(): Promise<void> {
  if (saveDebounceTimer !== null || Object.keys(pendingPatch).length > 0) {
    return;
  }
  const reqSeq = ++latestRequestSeq;
  try {
    const res = await app.callServerTool({
      name: "app_get_state",
      arguments: { hostTheme },
    });
    if (reqSeq !== latestRequestSeq) return;
    const sc = res.structuredContent as ServerPayload | undefined;
    if (sc) applyServerPayload(sc, true);
  } catch {
    // ignore transient polling errors
  }
}

function persistPrefs(patch: Partial<Prefs>, immediate = false): void {
  ++latestRequestSeq;

  // Optimistic local update
  state = {
    ...state,
    prefs: { ...state.prefs, ...patch },
  };
  state.resolved = resolveLocalVariant(state);

  engine.updateSettings({
    masterVolume: state.prefs.masterVolume,
    bedVolume: state.prefs.bedVolume,
    sfxVolume: state.prefs.sfxVolume,
    vignetteVolume: state.prefs.vignetteVolume,
    vignettesEnabled: state.prefs.vignettesEnabled,
    vignetteIntervalMin: state.prefs.vignetteIntervalMin,
    vignetteIntervalMax: state.prefs.vignetteIntervalMax,
    muted: state.prefs.muted,
  });

  void engine.setVariant(state.resolved.variantId);

  pendingPatch = { ...pendingPatch, ...patch };
  if (saveDebounceTimer !== null) {
    window.clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }

  const flush = async () => {
    const flushSeq = ++latestRequestSeq;
    const toSend = { ...pendingPatch, hostTheme };
    pendingPatch = {};
    try {
      const res = await app.callServerTool({
        name: "app_update_prefs",
        arguments: toSend,
      });
      if (flushSeq !== latestRequestSeq) return;
      const sc = res.structuredContent as ServerPayload | undefined;
      if (sc) applyServerPayload(sc, true);
    } catch {
      // ignore
    }
  };

  if (immediate) {
    void flush();
  } else {
    saveDebounceTimer = window.setTimeout(() => {
      saveDebounceTimer = null;
      void flush();
    }, 180);
  }
}

function startStatePolling(): void {
  if (pollTimer !== null) window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => {
    // Poll in BOTH auto and manual modes (with state diffing) so agent set_ambience updates reflect promptly
    if (!document.hidden) {
      void fetchState();
    }
  }, 5000);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getActiveCadence(prefs: Prefs): CadencePreset | null {
  for (const preset of CADENCE_PRESETS) {
    if (
      Math.abs(prefs.vignetteIntervalMin - preset.min) < 0.25 &&
      Math.abs(prefs.vignetteIntervalMax - preset.max) < 0.25
    ) {
      return preset;
    }
  }
  return null;
}

function updateVignetteButton(): void {
  const btn = document.getElementById("btn-play-vignette");
  if (!btn) return;
  if (vignettePlayingTitle) {
    btn.classList.add("playing");
    btn.textContent = "Playing Vignette…";
    btn.setAttribute("aria-pressed", "true");
    btn.setAttribute("title", "Click to stop vignette");
  } else {
    btn.classList.remove("playing");
    btn.textContent = "Play Vignette";
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("title", "Play musical vignette now");
  }
}

function formatLastChecked(epoch: number | null | undefined): string {
  if (!epoch || !Number.isFinite(epoch)) return "Not checked yet";
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000 - epoch));
  if (diffSec < 60) return "Checked just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Checked ${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Checked ${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `Checked ${diffDay}d ago`;
}

async function checkUpdatesNow(): Promise<void> {
  if (updateBusy) return;
  updateBusy = "checking";
  updateActionError = null;
  scheduleRender(false);
  try {
    const res = await app.callServerTool({
      name: "app_check_updates",
      arguments: { force: true, hostTheme },
    });
    if (res.isError) {
      const txt =
        Array.isArray(res.content) && res.content[0] && "text" in res.content[0]
          ? String(res.content[0].text)
          : "Failed to check for updates";
      updateActionError = txt;
    } else {
      const sc = res.structuredContent as ServerPayload | undefined;
      if (sc && sc.prefs) {
        ++latestRequestSeq;
        applyServerPayload(sc, false);
      }
    }
  } catch (err) {
    updateActionError = err instanceof Error ? err.message : "Failed to check for updates";
  } finally {
    updateBusy = null;
    scheduleRender(false);
  }
}

async function pullUpdateNow(): Promise<void> {
  if (updateBusy) return;
  updateBusy = "pulling";
  updateActionError = null;
  scheduleRender(false);
  try {
    const res = await app.callServerTool({
      name: "app_pull_update",
      arguments: { hostTheme },
    });
    if (res.isError) {
      const txt =
        Array.isArray(res.content) && res.content[0] && "text" in res.content[0]
          ? String(res.content[0].text)
          : "Update pull failed";
      updateActionError = txt;
    } else {
      const sc = res.structuredContent as ServerPayload | undefined;
      if (sc && sc.prefs) {
        ++latestRequestSeq;
        applyServerPayload(sc, false);
      }
    }
  } catch (err) {
    updateActionError = err instanceof Error ? err.message : "Failed to pull update";
  } finally {
    updateBusy = null;
    scheduleRender(false);
  }
}

async function toggleMainAudio(): Promise<void> {
  if (!engine.isRunning()) {
    if (state.prefs.muted) {
      persistPrefs({ muted: false }, true);
    }
    await engine.start(state.resolved.variantId);
    scheduleRender(true);
  } else {
    const nextMuted = !state.prefs.muted;
    persistPrefs({ muted: nextMuted }, true);
    scheduleRender(true);
  }
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  const res = state.resolved;
  const prefs = state.prefs;
  const spec = SOUNDSCAPES[res.variantId] || SOUNDSCAPES["shire-dark"];
  const running = engine.isRunning();
  const isAudible = running && !prefs.muted;

  const mainBtnLabel = !running
    ? "Enable Ambience"
    : prefs.muted
    ? "Unmute Ambience"
    : "Mute Ambience";

  const syncText = res.syncedWithRotator
    ? "Synced with Rotator"
    : prefs.mode === "auto"
    ? "Auto (Rotator Idle)"
    : "Manual";

  const pct = (v: number) => `${Math.round(v * 100)}%`;

  const variantOverrides = state.overrides?.[res.variantId];
  const hasLyriaVignette = Boolean(
    variantOverrides?.vignette ||
      (variantOverrides?.vignettes && variantOverrides.vignettes.length > 0)
  );

  const activeCadence = getActiveCadence(prefs);
  const cadenceLabel = activeCadence ? activeCadence.label : "Custom";

  const upd = state.updates;
  const installedVer = upd?.installedVersion || "1.1.0";
  const latestLabel = upd?.latestVersion
    ? `v${upd.latestVersion}`
    : upd?.latestTag || "";
  const updateAvailable = Boolean(upd?.updateAvailable && latestLabel);
  const safeReleaseUrl =
    typeof upd?.releaseUrl === "string" && /^https:\/\/github\.com\//i.test(upd.releaseUrl)
      ? upd.releaseUrl
      : null;
  const reloadRequired = Boolean(upd?.reloadRequired);
  const updateInterval = prefs.updateCheckIntervalHours ?? 12;
  const updateErr = updateActionError || upd?.lastError || null;
  const checkedText = updateErr
    ? `Check error: ${updateErr}`
    : updateAvailable
    ? `${formatLastChecked(upd?.lastCheckedEpoch)}`
    : upd?.lastCheckedEpoch
    ? `${formatLastChecked(upd.lastCheckedEpoch)} · Up to date`
    : "Not checked yet";

  const sfxPillsHtml = spec.sfx
    .map((s) => {
      const activeCls = firingSfxTimers.has(s.id) ? " firing" : "";
      const rareCls = s.rare ? " sfx-rare" : "";
      const titleText = s.rare
        ? `Rare ambient detail — click to preview ${s.label}`
        : `Click to preview ${s.label}`;
      return `<button type="button" class="sfx-pill${rareCls}${activeCls}" data-sfx-id="${escapeHtml(s.id)}" title="${escapeHtml(titleText)}">
        <span class="pill-dot"></span>
        <span class="pill-label">${escapeHtml(s.label)}</span>
      </button>`;
    })
    .join("");

  const realmButtonsHtml = REALM_LIST.map((r) => {
    const isActive = res.realm === r.id;
    const cls = [
      "realm-btn",
      isActive ? "active" : "",
      prefs.mode === "auto" && !isActive ? "dimmed" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const sub = r.darkOnly ? "Dark only" : "Light & Dark";
    return `<button type="button" class="${cls}" data-realm-id="${escapeHtml(r.id)}" aria-pressed="${isActive ? "true" : "false"}">
      <span>${escapeHtml(r.shortName)}</span>
      <span class="realm-sub">${sub}</span>
    </button>`;
  }).join("");

  const cadencePillsHtml = CADENCE_PRESETS.map((preset) => {
    const active = activeCadence?.id === preset.id;
    return `<button type="button" class="seg-btn${active ? " active" : ""}" data-cadence="${preset.id}" aria-pressed="${active ? "true" : "false"}" title="${preset.min}–${preset.max} min">
      ${preset.label}
    </button>`;
  }).join("");

  root.innerHTML = `
    <section class="card hero-card">
      <div class="hero-top">
        <div class="hero-info">
          <div class="realm-heading">
            <svg class="brand-icon" viewBox="0 0 128 128" width="20" height="20" aria-hidden="true">
              <circle cx="64" cy="64" r="52" fill="#132628" stroke="#deb05c" stroke-width="4" />
              <g fill="none" stroke="#f5d58e" stroke-linecap="round" stroke-linejoin="round">
                <line x1="46" y1="36" x2="46" y2="86" stroke-width="2" opacity="0.8" />
                <line x1="53" y1="38" x2="53" y2="75" stroke-width="2" opacity="0.8" />
                <line x1="60" y1="41" x2="60" y2="62" stroke-width="2" opacity="0.8" />
                <path d="M40 34 C36.5 52, 38.5 74, 42 92" stroke-width="4.5" />
                <path d="M40 34 C48 29.5, 58 39, 66 43" stroke-width="4.5" />
                <path d="M66 43 C62 64, 54 80, 42 92" stroke-width="5" />
              </g>
              <g fill="none" stroke="#deb05c" stroke-linecap="round">
                <path d="M74.5 55.5 A13.5 13.5 0 0 1 74.5 72.5" stroke-width="4" />
                <path d="M82 49 A22.5 22.5 0 0 1 82 79" stroke-width="3.6" opacity="0.8" />
                <path d="M89.5 43 A31.5 31.5 0 0 1 89.5 85" stroke-width="3.2" opacity="0.55" />
              </g>
            </svg>
            <h1 class="realm-title">${escapeHtml(spec.realmName)}</h1>
          </div>
          <p class="tagline">${escapeHtml(spec.tagline)}</p>
          <div class="badge-row">
            <span class="badge ${res.mode === "light" ? "mode-light" : "mode-dark"}">
              ${res.mode === "light" ? "☀ Light" : "☾ Dark"}
            </span>
            <span class="badge ${res.syncedWithRotator ? "sync-on" : ""}">
              <span class="dot${isAudible ? " pulse" : ""}"></span>
              ${escapeHtml(syncText)}
            </span>
          </div>
        </div>
        <div class="hero-actions">
          <button type="button" id="btn-dim" class="btn-secondary${dimmed ? " active" : ""}" aria-pressed="${dimmed ? "true" : "false"}" title="Focus dim (-6 dB)">
            Dim (-6 dB)
          </button>
          <button type="button" id="btn-toggle-audio" class="btn-primary${isAudible ? " active" : ""}" aria-pressed="${isAudible ? "true" : "false"}" title="${escapeHtml(mainBtnLabel)} (M)">
            ${escapeHtml(mainBtnLabel)}
          </button>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">Live Soundscape</h2>
        <span class="bed-meta">Click any sound to preview</span>
      </div>
      <div class="bed-row">
        <span class="bed-label">
          <span class="dot${isAudible ? " pulse" : ""}" style="color: var(--accent)"></span>
          ${escapeHtml(spec.bed.label)}
        </span>
        <span class="bed-meta">Continuous bed</span>
      </div>
      <div class="sfx-grid">
        ${sfxPillsHtml}
      </div>
      <div class="vignette-row">
        <div class="vignette-info">
          <span class="vignette-title-row">
            <span class="vignette-name">♪ ${escapeHtml(spec.vignette.title)}</span>
            ${hasLyriaVignette ? '<span class="badge badge-lyria">Lyria 4</span>' : ""}
          </span>
          <span class="vignette-sub">${escapeHtml(spec.vignette.modeName)} · ${cadenceLabel} (${Math.round(prefs.vignetteIntervalMin)}–${Math.round(prefs.vignetteIntervalMax)} min)</span>
        </div>
        <button type="button" id="btn-play-vignette" class="btn-secondary${vignettePlayingTitle ? " playing" : ""}" aria-pressed="${vignettePlayingTitle ? "true" : "false"}" title="${vignettePlayingTitle ? "Click to stop vignette" : "Play musical vignette now"}">
          ${vignettePlayingTitle ? "Playing Vignette…" : "Play Vignette"}
        </button>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">Mixer</h2>
        <span class="bed-meta">${prefs.muted ? "Muted" : isAudible ? (dimmed ? "Playing (Dimmed)" : "Playing") : "Standby"}</span>
      </div>
      <div class="slider-group">
        <div class="slider-row">
          <div class="slider-head">
            <label class="slider-label" for="sl-master">Master Volume <span class="slider-hint">Subtle background level</span></label>
            <span class="slider-val" id="val-master">${pct(prefs.masterVolume)}</span>
          </div>
          <input id="sl-master" type="range" min="0" max="100" value="${Math.round(prefs.masterVolume * 100)}" />
        </div>

        <div class="slider-row">
          <div class="slider-head">
            <label class="slider-label" for="sl-bed">Air Bed</label>
            <span class="slider-val" id="val-bed">${pct(prefs.bedVolume)}</span>
          </div>
          <input id="sl-bed" type="range" min="0" max="100" value="${Math.round(prefs.bedVolume * 100)}" />
        </div>

        <div class="slider-row">
          <div class="slider-head">
            <label class="slider-label" for="sl-sfx">Ambient SFX</label>
            <span class="slider-val" id="val-sfx">${pct(prefs.sfxVolume)}</span>
          </div>
          <input id="sl-sfx" type="range" min="0" max="100" value="${Math.round(prefs.sfxVolume * 100)}" />
        </div>

        <div class="slider-row">
          <div class="slider-head">
            <label class="slider-label" for="sl-vig">Musical Vignettes</label>
            <span class="slider-val" id="val-vig">${pct(prefs.vignetteVolume)}</span>
          </div>
          <input id="sl-vig" type="range" min="0" max="100" value="${Math.round(prefs.vignetteVolume * 100)}" />
        </div>
      </div>

      <div class="toggle-row">
        <label class="switch">
          <input id="chk-vignettes" type="checkbox" ${prefs.vignettesEnabled ? "checked" : ""} />
          <span>Musical vignettes (${Math.round(prefs.vignetteIntervalMin)}–${Math.round(prefs.vignetteIntervalMax)} min)</span>
        </label>
        <div class="cadence-segmented" role="group" aria-label="Vignette Cadence">
          ${cadencePillsHtml}
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">Source &amp; Realm</h2>
      </div>

      <div class="segmented" role="group" aria-label="Sync Mode">
        <button type="button" class="seg-btn${prefs.mode === "auto" ? " active" : ""}" data-sync-mode="auto" aria-pressed="${prefs.mode === "auto" ? "true" : "false"}">
          Follow Theme Rotator (Auto)
        </button>
        <button type="button" class="seg-btn${prefs.mode === "manual" ? " active" : ""}" data-sync-mode="manual" aria-pressed="${prefs.mode === "manual" ? "true" : "false"}">
          Manual Realm
        </button>
      </div>

      ${
        prefs.mode === "auto"
          ? `<div class="rotator-note">${
              state.rotator.available
                ? `Synced to Theme Rotator (Dark: ${escapeHtml(state.rotator.dark?.sourceLabel || "—")}, Light: ${escapeHtml(state.rotator.light?.sourceLabel || "—")}). Clicking any realm switches to Manual.`
                : "Theme Rotator state not detected yet — falling back to your selected realm until Rotator runs."
            }</div>`
          : ""
      }

      <div class="realm-grid">
        ${realmButtonsHtml}
      </div>

      <div class="section-label">Day / Night Variant</div>
      <div class="segmented" role="group" aria-label="Day/Night Mode">
        <button type="button" class="seg-btn${prefs.dayNightOverride === "auto" ? " active" : ""}" data-day-night="auto" aria-pressed="${prefs.dayNightOverride === "auto" ? "true" : "false"}">
          Auto (IDE)
        </button>
        <button type="button" class="seg-btn${prefs.dayNightOverride === "light" ? " active" : ""}" data-day-night="light" aria-pressed="${prefs.dayNightOverride === "light" ? "true" : "false"}">
          Light
        </button>
        <button type="button" class="seg-btn${prefs.dayNightOverride === "dark" ? " active" : ""}" data-day-night="dark" aria-pressed="${prefs.dayNightOverride === "dark" ? "true" : "false"}">
          Dark
        </button>
      </div>
    </section>

    <section class="card updates-card">
      <div class="card-header">
        <h2 class="card-title">Updates</h2>
        <div class="update-badges">
          <span class="badge">v${escapeHtml(installedVer)}</span>
          ${
            updateAvailable
              ? `<span class="badge badge-update-gold">${escapeHtml(latestLabel)} available</span>`
              : ""
          }
        </div>
      </div>

      <div class="updates-row">
        <span class="updates-label">Auto-check</span>
        <div class="cadence-segmented" role="group" aria-label="Update Check Cadence">
          <button type="button" class="seg-btn${updateInterval === 0 ? " active" : ""}" data-update-interval="0" aria-pressed="${updateInterval === 0 ? "true" : "false"}">
            Off
          </button>
          <button type="button" class="seg-btn${updateInterval === 24 ? " active" : ""}" data-update-interval="24" aria-pressed="${updateInterval === 24 ? "true" : "false"}">
            Daily (24h)
          </button>
          <button type="button" class="seg-btn${updateInterval === 12 ? " active" : ""}" data-update-interval="12" aria-pressed="${updateInterval === 12 ? "true" : "false"}">
            2×/day (12h)
          </button>
        </div>
      </div>

      <div class="updates-row">
        <span class="updates-status${updateErr ? " updates-error" : ""}">${escapeHtml(checkedText)}</span>
        <button type="button" id="btn-check-updates" class="btn-secondary" ${updateBusy ? "disabled" : ""}>
          ${updateBusy === "checking" ? "Checking…" : "Check Now"}
        </button>
      </div>

      ${
        updateAvailable
          ? `<div class="updates-action-row">
              <button type="button" id="btn-pull-update" class="btn-primary btn-pull-update" ${updateBusy ? "disabled" : ""}>
                ${updateBusy === "pulling" ? "Pulling Update…" : `Pull Update (${escapeHtml(latestLabel)})`}
              </button>
              ${
                safeReleaseUrl
                  ? `<a class="release-link" href="${escapeHtml(safeReleaseUrl)}" target="_blank" rel="noopener noreferrer">Release notes ↗</a>`
                  : ""
              }
            </div>`
          : ""
      }

      ${
        reloadRequired
          ? `<div class="updates-reload-notice">
              Updated to v${escapeHtml(upd?.lastPulledVersion || installedVer)} — reload Antigravity plugins to activate the new version.
            </div>`
          : ""
      }
    </section>
  `;

  bindEvents();
}

function bindEvents(): void {
  const toggleBtn = document.getElementById("btn-toggle-audio");
  toggleBtn?.addEventListener("click", () => {
    void toggleMainAudio();
  });

  const dimBtn = document.getElementById("btn-dim");
  dimBtn?.addEventListener("click", () => {
    dimmed = !dimmed;
    engine.setDimmed(dimmed);
    scheduleRender(true);
  });

  const vigBtn = document.getElementById("btn-play-vignette");
  vigBtn?.addEventListener("click", async () => {
    if (engine.isVignettePlaying()) {
      engine.stopVignette();
      return;
    }
    if (state.prefs.muted) {
      persistPrefs({ muted: false }, true);
    }
    await engine.triggerVignetteNow();
  });

  document.querySelectorAll<HTMLElement>("[data-sfx-id]").forEach((el) => {
    el.addEventListener("click", async () => {
      const id = el.dataset.sfxId;
      if (!id) return;
      if (state.prefs.muted) {
        persistPrefs({ muted: false }, true);
      }
      await engine.previewSfx(id);
    });
  });

  const bindSlider = (id: string, valId: string, key: keyof Prefs) => {
    const input = document.getElementById(id) as HTMLInputElement | null;
    const valEl = document.getElementById(valId);
    if (!input) return;

    input.addEventListener("pointerdown", (e: PointerEvent) => {
      isSliderDragging = true;
      try {
        input.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer capture is unavailable
      }
    });
    input.addEventListener("pointerup", endSliderInteraction);
    input.addEventListener("pointercancel", endSliderInteraction);

    input.addEventListener("input", () => {
      const v = Math.max(0, Math.min(1, Number(input.value) / 100));
      if (valEl) valEl.textContent = `${Math.round(v * 100)}%`;
      persistPrefs({ [key]: v } as Partial<Prefs>, false);
    });
  };

  bindSlider("sl-master", "val-master", "masterVolume");
  bindSlider("sl-bed", "val-bed", "bedVolume");
  bindSlider("sl-sfx", "val-sfx", "sfxVolume");
  bindSlider("sl-vig", "val-vig", "vignetteVolume");

  const chkVig = document.getElementById("chk-vignettes") as HTMLInputElement | null;
  chkVig?.addEventListener("change", () => {
    persistPrefs({ vignettesEnabled: chkVig.checked }, true);
    scheduleRender(true);
  });

  document.querySelectorAll<HTMLElement>("[data-cadence]").forEach((el) => {
    el.addEventListener("click", () => {
      const preset = CADENCE_PRESETS.find((p) => p.id === el.dataset.cadence);
      if (preset) {
        persistPrefs(
          {
            vignettesEnabled: true,
            vignetteIntervalMin: preset.min,
            vignetteIntervalMax: preset.max,
          },
          true
        );
        scheduleRender(true);
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-sync-mode]").forEach((el) => {
    el.addEventListener("click", () => {
      const mode = el.dataset.syncMode as "auto" | "manual";
      if (mode === "auto" || mode === "manual") {
        persistPrefs({ mode }, true);
        scheduleRender(true);
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-realm-id]").forEach((el) => {
    el.addEventListener("click", () => {
      const realm = el.dataset.realmId as RealmId;
      if (realm) {
        persistPrefs({ mode: "manual", manualRealm: realm }, true);
        scheduleRender(true);
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-day-night]").forEach((el) => {
    el.addEventListener("click", () => {
      const val = el.dataset.dayNight as "auto" | "light" | "dark";
      if (val === "auto" || val === "light" || val === "dark") {
        persistPrefs({ dayNightOverride: val }, true);
        scheduleRender(true);
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-update-interval]").forEach((el) => {
    el.addEventListener("click", () => {
      const val = Number(el.dataset.updateInterval);
      if (val === 0 || val === 12 || val === 24) {
        persistPrefs({ updateCheckIntervalHours: val }, true);
        scheduleRender(true);
      }
    });
  });

  const checkBtn = document.getElementById("btn-check-updates");
  checkBtn?.addEventListener("click", () => {
    void checkUpdatesNow();
  });

  const pullBtn = document.getElementById("btn-pull-update");
  pullBtn?.addEventListener("click", () => {
    void pullUpdateNow();
  });
}

// Global keyboard shortcut: 'M' toggles mute / enables ambience
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  ) {
    return;
  }
  if (e.key === "m" || e.key === "M") {
    e.preventDefault();
    void toggleMainAudio();
  }
});

// Clean up AudioContext & timers on unload
window.addEventListener("pagehide", () => {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  if (saveDebounceTimer !== null) {
    window.clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }
  engine.dispose();
});

// Immediately refresh state when panel becomes visible again
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    void fetchState();
  }
});

// Register MCP App handlers BEFORE connect()
app.ontoolresult = (result) => {
  const sc = result?.structuredContent as ServerPayload | undefined;
  if (sc) {
    ++latestRequestSeq;
    applyServerPayload(sc, true);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) {
    hostTheme = ctx.theme === "light" ? "light" : "dark";
    state.resolved = resolveLocalVariant(state);
    void engine.setVariant(state.resolved.variantId);
    scheduleRender(true);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  syncUiTheme();
};

async function init(): Promise<void> {
  scheduleRender(true);
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      hostTheme = ctx.theme === "light" ? "light" : "dark";
    }
    if (ctx?.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
    syncUiTheme();
    await fetchState();
    startStatePolling();
  } catch {
    // Allow standalone browser preview if not inside MCP host
    scheduleRender(true);
  }
}

void init();
