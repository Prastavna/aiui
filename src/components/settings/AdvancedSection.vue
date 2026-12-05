<script setup lang="ts">
import {
  AlertTriangle,
  Check,
  Clipboard,
  Database,
  Download,
  HardDrive,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import Button from "@/components/ui/Button.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import Switch from "@/components/ui/Switch.vue";
import Textarea from "@/components/ui/Textarea.vue";
import { APP_BUILT_AT, APP_COMMIT, APP_VERSION } from "@/lib/app-info";
import * as db from "@/lib/db";
import { clearDrafts, countDrafts } from "@/lib/drafts";
import { downloadText } from "@/lib/export";
import type { AppSettings } from "@/lib/types";
import { formatBytes } from "@/lib/utils";
import { showToast } from "@/lib/toast";
import { useChatsStore } from "@/stores/chats";
import { useProvidersStore } from "@/stores/providers";
import { useSettingsStore } from "@/stores/settings";

const chatsStore = useChatsStore();
const providersStore = useProvidersStore();
const settingsStore = useSettingsStore();

/* -------------------------------------------------------------------------- */
/* Storage and cleanup                                                        */
/* -------------------------------------------------------------------------- */

interface StorageSnapshot {
  chats: number;
  messages: number;
  drafts: number;
  localStorageBytes: number;
  usage: number | null;
  quota: number | null;
}

const stats = ref<StorageSnapshot | null>(null);
const statsBusy = ref(false);

function measureLocalStorage(): number {
  let bytes = 0;
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key) continue;
    bytes += (key.length + (localStorage.getItem(key)?.length ?? 0)) * 2;
  }
  return bytes;
}

async function refreshStats() {
  statsBusy.value = true;
  try {
    const [chats, messages] = await Promise.all([db.listChats(), db.getAllMessages()]);

    let usage: number | null = null;
    let quota: number | null = null;
    if ("storage" in navigator && navigator.storage.estimate) {
      try {
        const estimate = await navigator.storage.estimate();
        usage = estimate.usage ?? null;
        quota = estimate.quota ?? null;
      } catch {
        // Some browsers expose the API but reject in private contexts.
      }
    }

    stats.value = {
      chats: chats.length,
      messages: messages.length,
      drafts: countDrafts(),
      localStorageBytes: measureLocalStorage(),
      usage,
      quota,
    };
  } finally {
    statsBusy.value = false;
  }
}

const usagePercent = computed(() => {
  const value = stats.value;
  if (!value || value.usage === null || !value.quota) return null;
  const percent = (value.usage / value.quota) * 100;
  // Keep a visible sliver for tiny but non-zero usage.
  return percent > 0 && percent < 1 ? 1 : Math.round(percent);
});

function clearSavedDrafts() {
  clearDrafts();
  void refreshStats();
  showToast("Drafts cleared");
}

async function deleteAllChats() {
  if (!confirm("Delete all chats and messages? This cannot be undone.")) return;
  await chatsStore.deleteAll();
  await refreshStats();
  showToast("All chats deleted");
}

/* -------------------------------------------------------------------------- */
/* Diagnostics                                                               */
/* -------------------------------------------------------------------------- */

const cacheName = ref<string | null>(null);
const persisted = ref<boolean | null>(null);
const registration = ref<ServiceWorkerRegistration | null>(null);
const updateStatus = ref<string | null>(null);
const updateBusy = ref(false);

const standalone =
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

const appMode = import.meta.env.PROD ? "Production" : "Development";

const buildDate = computed(() => {
  const date = new Date(APP_BUILT_AT);
  return Number.isNaN(date.getTime()) ? APP_BUILT_AT : date.toLocaleString();
});

interface Capability {
  label: string;
  ok: boolean;
  pending?: boolean;
}

const capabilities = computed<Capability[]>(() => [
  { label: "Secure context", ok: window.isSecureContext },
  { label: "IndexedDB", ok: "indexedDB" in window },
  { label: "Service worker", ok: "serviceWorker" in navigator },
  {
    label: "Web Speech",
    ok: "SpeechRecognition" in window || "webkitSpeechRecognition" in window,
  },
  { label: "Web Share", ok: "share" in navigator },
  {
    label: "Persistent storage",
    ok: persisted.value === true,
    pending: persisted.value === null,
  },
  { label: "Installed app", ok: standalone },
]);

const diagnosticsText = computed(() =>
  [
    `aiui ${APP_VERSION}`,
    `commit ${APP_COMMIT}`,
    `built ${APP_BUILT_AT}`,
    `mode ${appMode.toLowerCase()}`,
    `cache ${cacheName.value ?? "none"}`,
    `installed ${standalone ? "yes" : "no"}`,
    ...capabilities.value.map(
      (capability) =>
        `${capability.label}: ${capability.pending ? "checking" : capability.ok ? "yes" : "no"}`,
    ),
  ].join("\n"),
);

async function loadDiagnostics() {
  if ("storage" in navigator && navigator.storage.persisted) {
    try {
      persisted.value = await navigator.storage.persisted();
    } catch {
      persisted.value = null;
    }
  }

  if ("caches" in window) {
    try {
      const keys = await caches.keys();
      cacheName.value = keys.find((key) => key.startsWith("aiui-")) ?? null;
    } catch {
      cacheName.value = null;
    }
  }

  if ("serviceWorker" in navigator) {
    try {
      registration.value = (await navigator.serviceWorker.getRegistration()) ?? null;
    } catch {
      registration.value = null;
    }
  }
}

async function copyDiagnostics() {
  try {
    await navigator.clipboard.writeText(diagnosticsText.value);
    showToast("Diagnostics copied");
  } catch {
    showToast("Couldn't copy diagnostics");
  }
}

async function checkForUpdates() {
  if (!("serviceWorker" in navigator)) {
    updateStatus.value = "Service workers are not supported in this browser.";
    return;
  }

  updateBusy.value = true;
  updateStatus.value = null;
  try {
    const current = registration.value ?? (await navigator.serviceWorker.getRegistration()) ?? null;
    if (!current) {
      updateStatus.value = import.meta.env.PROD
        ? "No service worker is registered yet. Reload once to install it."
        : "The service worker is disabled during development.";
      return;
    }

    registration.value = current;
    await current.update();

    if (current.waiting) updateStatus.value = "A new version is ready. Reload to apply it.";
    else if (current.installing) updateStatus.value = "Downloading a new version…";
    else updateStatus.value = "You're on the latest version.";
  } catch (error) {
    updateStatus.value = `Update check failed: ${
      error instanceof Error ? error.message : String(error)
    }`;
  } finally {
    updateBusy.value = false;
  }
}

/* -------------------------------------------------------------------------- */
/* Raw settings JSON                                                         */
/* -------------------------------------------------------------------------- */

function formatSettings(settings: AppSettings): string {
  return `${JSON.stringify(settings, null, 2)}\n`;
}

const settingsJson = ref("");
const settingsEdited = ref(false);
const settingsError = ref<string | null>(null);
const settingsFileInput = ref<HTMLInputElement | null>(null);

watch(
  () => settingsStore.settings,
  (value) => {
    if (!settingsEdited.value) settingsJson.value = formatSettings(value);
  },
  { deep: true, immediate: true },
);

function onSettingsJsonInput(value: string) {
  settingsJson.value = value;
  settingsEdited.value = true;
  settingsError.value = null;
}

function revertSettingsJson() {
  settingsJson.value = formatSettings(settingsStore.settings);
  settingsEdited.value = false;
  settingsError.value = null;
}

function applySettingsJson() {
  try {
    const parsed = JSON.parse(settingsJson.value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Settings must be a JSON object.");
    }
    settingsStore.replace(parsed as AppSettings);
    revertSettingsJson();
    showToast("Settings applied");
  } catch (error) {
    settingsError.value = error instanceof Error ? error.message : String(error);
  }
}

async function copySettingsJson() {
  try {
    await navigator.clipboard.writeText(settingsJson.value);
    showToast("Settings JSON copied");
  } catch {
    showToast("Couldn't copy settings");
  }
}

function downloadSettingsJson() {
  downloadText("aiui-settings.json", formatSettings(settingsStore.settings), "application/json");
}

async function loadSettingsFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;

  try {
    settingsJson.value = await file.text();
    settingsEdited.value = true;
    settingsError.value = null;
    showToast("Settings file loaded. Review it, then apply.");
  } catch (error) {
    settingsError.value = error instanceof Error ? error.message : String(error);
  }
}

/* -------------------------------------------------------------------------- */
/* Experimental                                                              */
/* -------------------------------------------------------------------------- */

const markdownThrottle = computed({
  get: () => String(settingsStore.settings.experimental.markdownThrottleMs),
  set: (raw: string) => {
    if (raw.trim() === "") {
      settingsStore.updateExperimental({ markdownThrottleMs: 0 });
      return;
    }
    const parsed = Number(raw);
    if (!Number.isNaN(parsed)) {
      settingsStore.updateExperimental({
        markdownThrottleMs: Math.min(500, Math.max(0, Math.round(parsed))),
      });
    }
  },
});

/* -------------------------------------------------------------------------- */
/* Danger zone                                                               */
/* -------------------------------------------------------------------------- */

function resetSettings() {
  if (!confirm("Reset all settings to defaults? Chats, providers, and API keys are kept.")) return;
  settingsStore.reset();
  settingsEdited.value = false;
  settingsJson.value = formatSettings(settingsStore.settings);
  showToast("Settings reset to defaults");
}

const eraseOpen = ref(false);
const eraseConfirm = ref("");
const erasing = ref(false);
const eraseError = ref<string | null>(null);
const canErase = computed(
  () => eraseConfirm.value.trim().toUpperCase() === "ERASE" && !erasing.value,
);

watch(eraseOpen, (open) => {
  if (open) return;
  eraseConfirm.value = "";
  eraseError.value = null;
});

async function eraseEverything() {
  if (!canErase.value) return;
  erasing.value = true;
  eraseError.value = null;

  try {
    await chatsStore.deleteAll();
    await db.deleteDatabase();
    localStorage.clear();
    sessionStorage.clear();
    window.location.reload();
  } catch (error) {
    eraseError.value = error instanceof Error ? error.message : String(error);
    erasing.value = false;
  }
}

onMounted(() => {
  void refreshStats();
  void loadDiagnostics();
});
</script>

<template>
  <section id="advanced" class="scroll-mt-28 lg:scroll-mt-16">
    <div>
      <h2 class="text-base font-semibold tracking-tight">Advanced</h2>
      <p class="mt-1 text-sm leading-6 text-muted-foreground">
        Storage, diagnostics, and optional behaviour. Everything here has sensible defaults, so you
        never need to open this section to use the app.
      </p>
    </div>

    <div class="mt-4 flex flex-col gap-4">
      <!-- Storage -->
      <div class="rounded-xl border border-border bg-card p-4 shadow-xs">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="flex items-start gap-2.5">
            <HardDrive class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div>
              <h3 class="text-sm font-semibold">Storage &amp; cleanup</h3>
              <p class="mt-0.5 text-xs leading-5 text-muted-foreground">
                What aiui keeps in this browser, and quick ways to reclaim space.
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            :disabled="statsBusy"
            @click="refreshStats"
          >
            <RefreshCw class="size-3.5" :class="statsBusy && 'animate-spin'" />
            Refresh
          </Button>
        </div>

        <div class="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div class="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
            <p class="text-[10px] font-medium tracking-[0.12em] text-muted-foreground uppercase">
              Chats
            </p>
            <p class="mt-1 text-lg leading-none font-semibold tabular-nums">
              {{ stats?.chats ?? "—" }}
            </p>
          </div>
          <div class="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
            <p class="text-[10px] font-medium tracking-[0.12em] text-muted-foreground uppercase">
              Messages
            </p>
            <p class="mt-1 text-lg leading-none font-semibold tabular-nums">
              {{ stats?.messages ?? "—" }}
            </p>
          </div>
          <div class="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
            <p class="text-[10px] font-medium tracking-[0.12em] text-muted-foreground uppercase">
              Drafts
            </p>
            <p class="mt-1 text-lg leading-none font-semibold tabular-nums">
              {{ stats?.drafts ?? "—" }}
            </p>
          </div>
          <div class="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
            <p class="text-[10px] font-medium tracking-[0.12em] text-muted-foreground uppercase">
              Providers
            </p>
            <p class="mt-1 text-lg leading-none font-semibold tabular-nums">
              {{ providersStore.providers.length }}
            </p>
          </div>
        </div>

        <div class="mt-3 rounded-lg border border-border bg-muted/20 p-3">
          <template v-if="usagePercent !== null && stats?.usage !== null && stats?.quota">
            <div class="flex items-center justify-between gap-3 text-xs">
              <span class="font-medium">Browser storage</span>
              <span class="font-mono text-muted-foreground">
                {{ formatBytes(stats.usage ?? 0) }} / {{ formatBytes(stats.quota ?? 0) }} ·
                {{ usagePercent }}%
              </span>
            </div>
            <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                class="h-full rounded-full bg-foreground/50 transition-[width] duration-300"
                :style="{ width: `${usagePercent}%` }"
              />
            </div>
            <p class="mt-1.5 text-[11px] leading-4 text-muted-foreground">
              Includes chat data, attachments, settings, and the offline app cache.
            </p>
          </template>
          <p v-else class="text-xs leading-5 text-muted-foreground">
            This browser does not expose a storage estimate. LocalStorage uses
            {{ formatBytes(stats?.localStorageBytes ?? 0) }}.
          </p>
          <p v-if="usagePercent !== null" class="mt-1 text-[11px] text-muted-foreground">
            LocalStorage alone: {{ formatBytes(stats?.localStorageBytes ?? 0) }}.
          </p>
        </div>

        <div class="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" size="sm" :disabled="!stats?.drafts" @click="clearSavedDrafts">
            <Trash2 class="size-3.5" />
            Clear drafts
          </Button>
          <Button
            variant="outline"
            size="sm"
            class="text-destructive"
            :disabled="!stats?.chats"
            @click="deleteAllChats"
          >
            <Trash2 class="size-3.5" />
            Delete all chats
          </Button>
        </div>
      </div>

      <!-- Diagnostics -->
      <div class="rounded-xl border border-border bg-card p-4 shadow-xs">
        <div class="flex items-start gap-2.5">
          <Database class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div>
            <h3 class="text-sm font-semibold">Diagnostics</h3>
            <p class="mt-0.5 text-xs leading-5 text-muted-foreground">
              Build details and browser capabilities. Useful when reporting a problem.
            </p>
          </div>
        </div>

        <dl class="mt-4 grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
          <div class="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
            <dt class="text-muted-foreground">Version</dt>
            <dd class="font-mono">{{ APP_VERSION }}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
            <dt class="text-muted-foreground">Commit</dt>
            <dd class="truncate font-mono">{{ APP_COMMIT }}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
            <dt class="text-muted-foreground">Built</dt>
            <dd class="truncate font-mono">{{ buildDate }}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
            <dt class="text-muted-foreground">Mode</dt>
            <dd class="font-mono">{{ appMode }}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
            <dt class="text-muted-foreground">Service worker cache</dt>
            <dd class="truncate font-mono">{{ cacheName ?? "None" }}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-3 border-b border-border/60 pb-2">
            <dt class="text-muted-foreground">Installed app</dt>
            <dd class="font-mono">{{ standalone ? "Yes" : "No" }}</dd>
          </div>
        </dl>

        <ul class="mt-3 flex flex-wrap gap-1.5">
          <li
            v-for="capability in capabilities"
            :key="capability.label"
            class="inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px]"
            :class="
              capability.pending
                ? 'border-border text-muted-foreground'
                : capability.ok
                  ? 'border-border text-foreground'
                  : 'border-destructive/25 text-destructive'
            "
          >
            <Check v-if="capability.ok" class="size-3" />
            <X v-else-if="!capability.pending" class="size-3" />
            {{ capability.label }}
            <span v-if="capability.pending" class="text-muted-foreground">· checking</span>
          </li>
        </ul>

        <div class="mt-4 flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" @click="copyDiagnostics">
            <Clipboard class="size-3.5" />
            Copy diagnostics
          </Button>
          <Button variant="outline" size="sm" :disabled="updateBusy" @click="checkForUpdates">
            <RefreshCw class="size-3.5" :class="updateBusy && 'animate-spin'" />
            Check for updates
          </Button>
        </div>
        <p
          v-if="updateStatus"
          role="status"
          aria-live="polite"
          class="mt-2 text-xs leading-5 text-muted-foreground"
        >
          {{ updateStatus }}
        </p>
      </div>

      <!-- Raw settings -->
      <div class="rounded-xl border border-border bg-card p-4 shadow-xs">
        <div class="flex items-start gap-2.5">
          <Database class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div>
            <h3 class="text-sm font-semibold">Settings JSON</h3>
            <p class="mt-0.5 text-xs leading-5 text-muted-foreground">
              Edit the stored settings directly. Applying replaces the current settings, while chats
              and providers are left alone.
            </p>
          </div>
        </div>

        <Textarea
          :model-value="settingsJson"
          :rows="10"
          class="mt-3 font-mono text-xs"
          aria-label="Settings JSON"
          spellcheck="false"
          @update:model-value="onSettingsJsonInput"
        />

        <p v-if="settingsError" class="mt-2 text-xs leading-5 text-destructive">
          {{ settingsError }}
        </p>
        <p v-else-if="settingsEdited" class="mt-2 text-xs leading-5 text-muted-foreground">
          Unsaved changes. Apply them, or revert to the current settings.
        </p>

        <div class="mt-3 flex flex-wrap gap-2">
          <Button size="sm" :disabled="!settingsEdited" @click="applySettingsJson">Apply</Button>
          <Button variant="ghost" size="sm" :disabled="!settingsEdited" @click="revertSettingsJson">
            <RotateCcw class="size-3.5" />
            Revert
          </Button>
          <Button variant="outline" size="sm" @click="copySettingsJson">
            <Clipboard class="size-3.5" />
            Copy
          </Button>
          <Button variant="outline" size="sm" @click="downloadSettingsJson">
            <Download class="size-3.5" />
            Download
          </Button>
          <Button variant="outline" size="sm" @click="settingsFileInput?.click()">
            <Upload class="size-3.5" />
            Load file
          </Button>
          <input
            ref="settingsFileInput"
            type="file"
            accept="application/json"
            class="hidden"
            @change="loadSettingsFile"
          />
        </div>
      </div>

      <!-- Experimental -->
      <div class="rounded-xl border border-border bg-card p-4 shadow-xs">
        <div class="flex items-start gap-2.5">
          <AlertTriangle class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div>
            <h3 class="text-sm font-semibold">Experimental</h3>
            <p class="mt-0.5 text-xs leading-5 text-muted-foreground">
              Small internal knobs. The defaults are right for most people.
            </p>
          </div>
        </div>

        <div class="mt-4 flex flex-col gap-4">
          <div class="flex items-center justify-between gap-4">
            <div>
              <Label for="markdown-throttle">Markdown render interval</Label>
              <p class="mt-1 text-xs leading-5 text-muted-foreground">
                How often streamed Markdown is redrawn, in milliseconds. 0 redraws on every token;
                60 is the default.
              </p>
            </div>
            <Input
              id="markdown-throttle"
              v-model="markdownThrottle"
              type="number"
              min="0"
              max="500"
              step="10"
              class="w-24 shrink-0"
            />
          </div>

          <div class="flex items-center justify-between gap-4 border-t border-border pt-4">
            <div>
              <Label for="auto-scroll">Auto-scroll while replying</Label>
              <p class="mt-1 text-xs leading-5 text-muted-foreground">
                Follow the end of the conversation as a reply streams in. Turn this off to keep your
                place while reading.
              </p>
            </div>
            <Switch id="auto-scroll" v-model="settingsStore.settings.experimental.autoScroll" />
          </div>

          <div class="flex items-center justify-between gap-4 border-t border-border pt-4">
            <div>
              <Label for="debug-metadata">Show debug metadata</Label>
              <p class="mt-1 text-xs leading-5 text-muted-foreground">
                Show the model id and finish reason under assistant replies.
              </p>
            </div>
            <Switch
              id="debug-metadata"
              v-model="settingsStore.settings.experimental.showDebugMetadata"
            />
          </div>
        </div>
      </div>

      <!-- Danger zone -->
      <div class="rounded-xl border border-destructive/25 bg-destructive/5 p-4">
        <div class="flex items-start gap-2.5">
          <ShieldAlert class="mt-0.5 size-4 shrink-0 text-destructive" />
          <div>
            <h3 class="text-sm font-semibold text-destructive">Danger zone</h3>
            <p class="mt-0.5 text-xs leading-5 text-muted-foreground">
              Resetting keeps your chats and providers. Erasing removes everything stored in this
              browser.
            </p>
          </div>
        </div>

        <div class="mt-4 flex flex-col gap-3">
          <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p class="text-sm font-medium">Reset settings</p>
              <p class="mt-0.5 text-xs leading-5 text-muted-foreground">
                Restore theme, defaults, prompts, and experimental options to their initial values.
              </p>
            </div>
            <Button variant="outline" size="sm" class="sm:shrink-0" @click="resetSettings">
              <RotateCcw class="size-3.5" />
              Reset settings
            </Button>
          </div>

          <div
            class="flex flex-col gap-3 border-t border-destructive/15 pt-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <div>
              <p class="text-sm font-medium">Erase all local data</p>
              <p class="mt-0.5 text-xs leading-5 text-muted-foreground">
                Delete chats, messages, drafts, provider keys, prompts, and settings. This cannot be
                undone.
              </p>
            </div>
            <Button variant="destructive" size="sm" class="sm:shrink-0" @click="eraseOpen = true">
              <Trash2 class="size-3.5" />
              Erase everything
            </Button>
          </div>
        </div>
      </div>
    </div>

    <Dialog
      v-model:open="eraseOpen"
      title="Erase all local data?"
      description="Chats, messages, drafts, provider keys, prompts, and settings will be deleted from this browser."
    >
      <div class="flex flex-col gap-1.5">
        <Label for="erase-confirm">
          Type
          <span class="font-mono font-semibold">ERASE</span>
          to confirm
        </Label>
        <Input id="erase-confirm" v-model="eraseConfirm" placeholder="ERASE" autocomplete="off" />
      </div>

      <p v-if="eraseError" class="text-xs leading-5 text-destructive">{{ eraseError }}</p>

      <div
        class="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end"
      >
        <Button variant="outline" :disabled="erasing" @click="eraseOpen = false">Cancel</Button>
        <Button variant="destructive" :disabled="!canErase" @click="eraseEverything">
          {{ erasing ? "Erasing…" : "Erase everything" }}
        </Button>
      </div>
    </Dialog>
  </section>
</template>
