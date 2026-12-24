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
  };
  overrides: OverridesMap;
  serverTimeEpoch?: number;
}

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

const app = new App({ name: "Middle-earth Ambience", version: "1.0.0" }, {});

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
    render();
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

function resolveLocalVariant(payload: ServerPayload): ResolvedState {
  const prefs = payload.prefs;
  const effectiveMode: "light" | "dark" =
    prefs.dayNightOverride === "auto" ? hostTheme : prefs.dayNightOverride;

  let realm: RealmId = prefs.manualRealm;
  let source: "rotator" | "manual" = "manual";
  let synced = false;

  if (prefs.mode === "auto" && payload.rotator?.available) {
    const slot = payload.rotator[effectiveMode] || payload.rotator.dark || payload.rotator.light;
    if (slot) {
      realm = slot.realm;
      source = "rotator";
      synced = true;
    }
  }

  const meta = REALM_LIST.find((r) => r.id === realm) || REALM_LIST[1];
  const finalMode: "light" | "dark" = meta.darkOnly ? "dark" : effectiveMode;
  const variantId = `${meta.id}-${finalMode}` as VariantId;

  return {
    variantId: SOUNDSCAPES[variantId] ? variantId : "shire-dark",
    realm: meta.id,
    realmName: meta.name,
    darkOnly: meta.darkOnly,
    mode: finalMode,
    source,
    syncedWithRotator: synced,
  };
}

function applyServerPayload(payload: ServerPayload | undefined, shouldRender = true): void {
  if (!payload || !payload.prefs) return;
  const prevVariant = state.resolved.variantId;
  state = {
    ...payload,
    resolved: resolveLocalVariant(payload),
  };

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

  if (engine.isRunning() && state.resolved.variantId !== prevVariant) {
    void engine.setVariant(state.resolved.variantId);
  }

  if (shouldRender) {
    render();
  }
}

async function fetchState(): Promise<void> {
  try {
    const res = await app.callServerTool({
      name: "app_get_state",
      arguments: { hostTheme },
    });
    const sc = res.structuredContent as ServerPayload | undefined;
    if (sc) applyServerPayload(sc, true);
  } catch {
    // ignore transient polling errors
  }
}

function persistPrefs(patch: Partial<Prefs>, immediate = false): void {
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

  if (engine.isRunning()) {
    void engine.setVariant(state.resolved.variantId);
  }

  pendingPatch = { ...pendingPatch, ...patch };
  if (saveDebounceTimer !== null) {
    window.clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }

  const flush = async () => {
    const toSend = { ...pendingPatch, hostTheme };
    pendingPatch = {};
    try {
      const res = await app.callServerTool({
        name: "app_update_prefs",
        arguments: toSend,
      });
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

function startRotatorPolling(): void {
  if (pollTimer !== null) window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => {
    if (state.prefs.mode === "auto") {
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

function updateVignetteButton(): void {
  const btn = document.getElementById("btn-play-vignette");
  if (!btn) return;
  if (vignettePlayingTitle) {
    btn.classList.add("playing");
    btn.textContent = "Playing Vignette…";
  } else {
    btn.classList.remove("playing");
    btn.textContent = "Play Vignette";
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

  const sfxPillsHtml = spec.sfx
    .map((s) => {
      const activeCls = firingSfxTimers.has(s.id) ? " firing" : "";
      return `<button type="button" class="sfx-pill${activeCls}" data-sfx-id="${escapeHtml(s.id)}" title="Click to preview ${escapeHtml(s.label)}">
        <span class="pill-dot"></span>
        <span>${escapeHtml(s.label)}</span>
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
    return `<button type="button" class="${cls}" data-realm-id="${escapeHtml(r.id)}">
      <span>${escapeHtml(r.shortName)}</span>
      <span class="realm-sub">${sub}</span>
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
        <button type="button" id="btn-toggle-audio" class="btn-primary${isAudible ? " active" : ""}">
          ${escapeHtml(mainBtnLabel)}
        </button>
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
          <span class="vignette-name">♪ ${escapeHtml(spec.vignette.title)}</span>
          <span class="vignette-sub">${escapeHtml(spec.vignette.modeName)} · Rare ${Math.round(prefs.vignetteIntervalMin)}–${Math.round(prefs.vignetteIntervalMax)} min</span>
        </div>
        <button type="button" id="btn-play-vignette" class="btn-secondary${vignettePlayingTitle ? " playing" : ""}">
          ${vignettePlayingTitle ? "Playing Vignette…" : "Play Vignette"}
        </button>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">Mixer</h2>
        <span class="bed-meta">${prefs.muted ? "Muted" : isAudible ? "Playing" : "Standby"}</span>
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
          <span>Rare musical vignettes (${Math.round(prefs.vignetteIntervalMin)}–${Math.round(prefs.vignetteIntervalMax)} min)</span>
        </label>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <h2 class="card-title">Source &amp; Realm</h2>
      </div>

      <div class="segmented" role="group" aria-label="Sync Mode">
        <button type="button" class="seg-btn${prefs.mode === "auto" ? " active" : ""}" data-sync-mode="auto">
          Follow Theme Rotator (Auto)
        </button>
        <button type="button" class="seg-btn${prefs.mode === "manual" ? " active" : ""}" data-sync-mode="manual">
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
        <button type="button" class="seg-btn${prefs.dayNightOverride === "auto" ? " active" : ""}" data-day-night="auto">
          Auto (IDE)
        </button>
        <button type="button" class="seg-btn${prefs.dayNightOverride === "light" ? " active" : ""}" data-day-night="light">
          Light
        </button>
        <button type="button" class="seg-btn${prefs.dayNightOverride === "dark" ? " active" : ""}" data-day-night="dark">
          Dark
        </button>
      </div>
    </section>
  `;

  bindEvents();
}

function bindEvents(): void {
  const toggleBtn = document.getElementById("btn-toggle-audio");
  toggleBtn?.addEventListener("click", async () => {
    if (!engine.isRunning()) {
      if (state.prefs.muted) {
        persistPrefs({ muted: false }, true);
      }
      await engine.start(state.resolved.variantId);
      render();
    } else {
      const nextMuted = !state.prefs.muted;
      persistPrefs({ muted: nextMuted }, true);
      render();
    }
  });

  const vigBtn = document.getElementById("btn-play-vignette");
  vigBtn?.addEventListener("click", async () => {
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
    input?.addEventListener("input", () => {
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
  });

  document.querySelectorAll<HTMLElement>("[data-sync-mode]").forEach((el) => {
    el.addEventListener("click", () => {
      const mode = el.dataset.syncMode as "auto" | "manual";
      if (mode === "auto" || mode === "manual") {
        persistPrefs({ mode }, true);
        render();
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-realm-id]").forEach((el) => {
    el.addEventListener("click", () => {
      const realm = el.dataset.realmId as RealmId;
      if (realm) {
        persistPrefs({ mode: "manual", manualRealm: realm }, true);
        render();
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-day-night]").forEach((el) => {
    el.addEventListener("click", () => {
      const val = el.dataset.dayNight as "auto" | "light" | "dark";
      if (val === "auto" || val === "light" || val === "dark") {
        persistPrefs({ dayNightOverride: val }, true);
        render();
      }
    });
  });
}

// Register MCP App handlers BEFORE connect()
app.ontoolresult = (result) => {
  const sc = result?.structuredContent as ServerPayload | undefined;
  if (sc) applyServerPayload(sc, true);
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) {
    hostTheme = ctx.theme === "light" ? "light" : "dark";
    applyDocumentTheme(ctx.theme);
    state.resolved = resolveLocalVariant(state);
    if (engine.isRunning()) {
      void engine.setVariant(state.resolved.variantId);
    }
    render();
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
};

async function init(): Promise<void> {
  render();
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      hostTheme = ctx.theme === "light" ? "light" : "dark";
      applyDocumentTheme(ctx.theme);
    }
    if (ctx?.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
    await fetchState();
    startRotatorPolling();
  } catch {
    // Allow standalone browser preview if not inside MCP host
    render();
  }
}

void init();
