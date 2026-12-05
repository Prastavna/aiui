<script setup lang="ts">
import {
  ArrowLeft,
  Bookmark,
  ChevronDown,
  Database,
  Download,
  Lock,
  Monitor,
  Moon,
  Palette,
  Plug,
  Plus,
  ScrollText,
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
  Upload,
  Wrench,
  X,
} from "lucide-vue-next";
import type { Component } from "vue";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import ModelPicker from "@/components/chat/ModelPicker.vue";
import AddProviderDialog from "@/components/settings/AddProviderDialog.vue";
import AdvancedSection from "@/components/settings/AdvancedSection.vue";
import ChangelogSection from "@/components/settings/ChangelogSection.vue";
import ProviderCard from "@/components/settings/ProviderCard.vue";
import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import Switch from "@/components/ui/Switch.vue";
import Textarea from "@/components/ui/Textarea.vue";
import { APP_VERSION } from "@/lib/app-info";
import { LATEST_CHANGELOG_VERSION } from "@/lib/changelog";
import * as db from "@/lib/db";
import type { AppSettings, ExportBundle, ModelRef } from "@/lib/types";
import { useChatsStore } from "@/stores/chats";
import { useProvidersStore } from "@/stores/providers";
import { useSettingsStore } from "@/stores/settings";

// Declared so the app shell's shared RouterView listener is absorbed here too;
// settings has no drawer of its own.
defineEmits<{ "toggle-sidebar": [] }>();

const router = useRouter();
const providersStore = useProvidersStore();
const settingsStore = useSettingsStore();
const chatsStore = useChatsStore();

const addOpen = ref(false);
const importInput = ref<HTMLInputElement | null>(null);
const includeKeys = ref(false);
/** Separate messages: provider changes happen far from the Data actions. */
const providerStatus = ref<string | null>(null);
const dataStatus = ref<string | null>(null);
const query = ref("");

interface SettingsSection {
  id: string;
  label: string;
  icon: Component;
  keywords: string[];
}

const sections: SettingsSection[] = [
  {
    id: "providers",
    label: "Providers",
    icon: Plug,
    keywords: [
      "provider",
      "api key",
      "key",
      "model",
      "base url",
      "cors",
      "openai",
      "anthropic",
      "google",
      "openrouter",
      "ollama",
      "local",
    ],
  },
  {
    id: "defaults",
    label: "Defaults",
    icon: SlidersHorizontal,
    keywords: [
      "model",
      "temperature",
      "top p",
      "max tokens",
      "system prompt",
      "context",
      "fallback",
      "generation",
    ],
  },
  {
    id: "prompts",
    label: "Prompts",
    icon: Bookmark,
    keywords: ["prompt", "saved", "template", "composer"],
  },
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    keywords: ["theme", "dark", "light", "system", "enter", "send", "usage", "tokens", "cost"],
  },
  {
    id: "data",
    label: "Data",
    icon: Database,
    keywords: ["export", "import", "backup", "restore", "json", "keys"],
  },
  {
    id: "advanced",
    label: "Advanced",
    icon: Wrench,
    keywords: [
      "storage",
      "cleanup",
      "drafts",
      "diagnostics",
      "version",
      "commit",
      "browser",
      "capabilities",
      "service worker",
      "updates",
      "json",
      "experimental",
      "throttle",
      "debug",
      "auto-scroll",
      "reset",
      "erase",
      "danger",
    ],
  },
  {
    id: "changelog",
    label: "Changelog",
    icon: ScrollText,
    keywords: ["release", "releases", "notes", "what's new", "version", "updates"],
  },
];

const normalizedQuery = computed(() => query.value.trim().toLowerCase());

const visibleSections = computed(() => {
  const needle = normalizedQuery.value;
  if (!needle) return sections;
  return sections.filter((section) =>
    `${section.label} ${section.keywords.join(" ")}`.toLowerCase().includes(needle),
  );
});

function isVisible(id: string) {
  return visibleSections.value.some((section) => section.id === id);
}

const changelogUnread = computed(
  () =>
    LATEST_CHANGELOG_VERSION !== null &&
    settingsStore.settings.changelogSeenVersion !== LATEST_CHANGELOG_VERSION,
);

const activeSection = ref("providers");
let observer: IntersectionObserver | null = null;

function setActiveSection(id: string) {
  activeSection.value = id;
  // Opening the changelog is what counts as reading it.
  if (id === "changelog" && changelogUnread.value && LATEST_CHANGELOG_VERSION) {
    settingsStore.markChangelogSeen(LATEST_CHANGELOG_VERSION);
  }
}

onMounted(() => {
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) setActiveSection(entry.target.id);
      }
    },
    { rootMargin: "-15% 0px -70% 0px" },
  );
  for (const section of sections) {
    const element = document.getElementById(section.id);
    if (element) observer.observe(element);
  }
});

onUnmounted(() => observer?.disconnect());

// Keep the active marker on a section that survived the filter.
watch(visibleSections, (visible) => {
  if (!visible.length) return;
  if (!visible.some((section) => section.id === activeSection.value)) {
    activeSection.value = visible[0].id;
  }
});

function goTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const promptTitle = ref("");
const promptText = ref("");

function addSavedPrompt() {
  if (!promptText.value.trim()) return;
  settingsStore.addPrompt(promptTitle.value, promptText.value);
  promptTitle.value = "";
  promptText.value = "";
}

const providerCount = computed(() => providersStore.providers.length);
const modelCount = computed(() =>
  providersStore.providers.reduce((total, provider) => total + provider.cachedModels.length, 0),
);

const themeOptions = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
] as const;

function onProviderAdded(label: string) {
  providerStatus.value = `${label} added. Expand it to enter your API key.`;
}

/** Numeric defaults use "" for unset, matching the per-chat override fields. */
function numericDefault(key: "temperature" | "topP" | "maxOutputTokens") {
  return computed({
    get: () => {
      const value = settingsStore.settings.defaults[key];
      return value === null ? "" : String(value);
    },
    set: (raw: string) => {
      if (raw.trim() === "") {
        settingsStore.updateDefaults({ [key]: null });
        return;
      }
      const parsed = Number(raw);
      if (!Number.isNaN(parsed)) settingsStore.updateDefaults({ [key]: parsed });
    },
  });
}

const temperature = numericDefault("temperature");
const topP = numericDefault("topP");
const maxOutputTokens = numericDefault("maxOutputTokens");

const contextLimit = computed({
  get: () => String(settingsStore.settings.contextLimit),
  set: (raw: string) => {
    const parsed = Number(raw);
    if (!Number.isNaN(parsed) && parsed >= 0) {
      settingsStore.settings.contextLimit = Math.floor(parsed);
    }
  },
});

const contextWindow = computed({
  get: () => String(settingsStore.settings.contextWindow),
  set: (raw: string) => {
    const parsed = Number(raw);
    if (!Number.isNaN(parsed) && parsed >= 0) {
      settingsStore.settings.contextWindow = Math.floor(parsed);
    }
  },
});

async function exportData() {
  const [chats, messages] = await Promise.all([db.listChats(), db.getAllMessages()]);

  const bundle: ExportBundle = {
    version: 1,
    exportedAt: Date.now(),
    chats,
    // Blobs don't survive JSON; images are dropped and PDF originals are
    // dropped, while extracted text remains useful in a backup.
    messages: messages.map((message) => ({
      ...message,
      attachments: message.attachments
        .filter((attachment) => attachment.kind === "text" || attachment.kind === "pdf")
        .map(({ blob: _blob, ...rest }) => rest),
    })),
    providers: providersStore.providers.map((provider) =>
      includeKeys.value ? provider : { ...provider, apiKey: "" },
    ),
    settings: settingsStore.settings,
  };

  const blob = new Blob([JSON.stringify(bundle, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `aiui-export-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  URL.revokeObjectURL(url);

  dataStatus.value = includeKeys.value
    ? "Exported, including API keys — treat the file as a secret."
    : "Exported without API keys. Images and PDF originals were not included; extracted PDF text was.";
}

async function importData(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;

  try {
    const bundle = JSON.parse(await file.text()) as Partial<ExportBundle>;
    if (bundle.version !== 1) throw new Error("Unrecognised export format.");

    if (bundle.chats && bundle.messages) {
      await db.importData(bundle.chats, bundle.messages);
      await chatsStore.loadChats();
    }
    if (bundle.providers) {
      // Merge rather than replace, and never blank an existing key with "".
      const existing = providersStore.providers;
      const merged = [...existing];
      for (const incoming of bundle.providers) {
        const index = merged.findIndex((p) => p.id === incoming.id);
        if (index === -1) merged.push(incoming);
        else
          merged[index] = {
            ...incoming,
            apiKey: incoming.apiKey || merged[index].apiKey,
          };
      }
      providersStore.replaceAll(merged);
    }
    if (bundle.settings) settingsStore.replace(bundle.settings as AppSettings);

    dataStatus.value = "Import complete.";
  } catch (error) {
    dataStatus.value = `Import failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function openAddProvider() {
  addOpen.value = true;
}

const sectionLinkClass = (id: string) =>
  id === activeSection.value
    ? "bg-accent font-medium text-foreground"
    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground";

const searchInputClass =
  "h-9 w-full rounded-lg border border-input bg-background pr-8 pl-8 text-sm shadow-xs outline-none transition-[color,box-shadow,border-color] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20";
</script>

<template>
  <header
    class="flex min-h-14 shrink-0 items-center gap-2 border-b border-border bg-background/90 px-2.5 pt-safe backdrop-blur sm:px-4"
  >
    <Button
      variant="ghost"
      size="icon-sm"
      class="size-11 sm:size-9"
      aria-label="Back to chat"
      title="Back to chat"
      @click="router.push('/')"
    >
      <ArrowLeft class="size-4" />
    </Button>
    <div class="min-w-0">
      <h1 class="truncate text-sm font-semibold tracking-tight">Settings</h1>
    </div>
    <p class="ml-auto hidden items-center gap-2 text-xs text-muted-foreground sm:flex">
      <span>Saved automatically</span>
      <span class="text-border">·</span>
      <span class="font-mono">v{{ APP_VERSION }}</span>
    </p>
  </header>

  <div class="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
    <div class="mx-auto max-w-5xl px-4 pt-3 pb-10 sm:px-6 lg:flex lg:gap-10 lg:pt-6">
      <!-- Section nav: search plus scrollable pills on mobile. -->
      <nav
        aria-label="Settings sections"
        class="sticky top-0 z-20 -mx-4 mb-4 border-b border-border bg-background/95 px-4 py-2 backdrop-blur lg:hidden"
      >
        <div class="relative">
          <Search
            class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <input
            v-model="query"
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            :class="searchInputClass"
          />
          <button
            v-if="query"
            type="button"
            class="absolute top-1/2 right-0.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            aria-label="Clear settings search"
            @click="query = ''"
          >
            <X class="size-3.5" />
          </button>
        </div>

        <div class="no-scrollbar mt-2 flex gap-1 overflow-x-auto">
          <button
            v-for="section in visibleSections"
            :key="section.id"
            type="button"
            class="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors"
            :class="sectionLinkClass(section.id)"
            :aria-current="section.id === activeSection ? 'true' : undefined"
            @click="goTo(section.id)"
          >
            <component :is="section.icon" class="size-3.5 shrink-0" />
            {{ section.label }}
            <span
              v-if="section.id === 'changelog' && changelogUnread"
              class="size-1.5 rounded-full bg-foreground"
              aria-label="Unread changes"
            />
          </button>
        </div>
      </nav>

      <!-- Desktop rail: the same search and sections, sticky beside the content. -->
      <nav
        aria-label="Settings sections"
        class="sticky top-6 hidden h-fit w-44 shrink-0 flex-col gap-1 lg:flex"
      >
        <div class="relative mb-2">
          <Search
            class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <input
            v-model="query"
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            :class="searchInputClass"
          />
          <button
            v-if="query"
            type="button"
            class="absolute top-1/2 right-0.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            aria-label="Clear settings search"
            @click="query = ''"
          >
            <X class="size-3.5" />
          </button>
        </div>

        <button
          v-for="section in visibleSections"
          :key="section.id"
          type="button"
          class="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25"
          :class="sectionLinkClass(section.id)"
          :aria-current="section.id === activeSection ? 'true' : undefined"
          @click="goTo(section.id)"
        >
          <component :is="section.icon" class="size-4 shrink-0" />
          <span class="min-w-0 flex-1 truncate">{{ section.label }}</span>
          <span
            v-if="section.id === 'changelog' && changelogUnread"
            class="size-1.5 shrink-0 rounded-full bg-foreground"
            aria-label="Unread changes"
          />
        </button>
      </nav>

      <div class="flex min-w-0 max-w-2xl flex-1 flex-col gap-10">
        <div
          v-if="!visibleSections.length"
          class="rounded-xl border border-dashed border-input px-4 py-10 text-center"
        >
          <p class="text-sm font-medium">No settings match “{{ query.trim() }}”.</p>
          <p class="mt-1 text-xs text-muted-foreground">
            Try a provider name, a control like “temperature”, or “changelog”.
          </p>
          <Button variant="outline" size="sm" class="mt-3" @click="query = ''">
            Clear search
          </Button>
        </div>

        <!-- Providers -->
        <section
          v-show="isVisible('providers')"
          id="providers"
          class="scroll-mt-28 lg:scroll-mt-16"
        >
          <div>
            <h2 class="text-base font-semibold tracking-tight">Providers</h2>
            <p class="mt-1 text-sm leading-6 text-muted-foreground">
              Requests go straight from this page to the provider — nothing passes through a server.
            </p>
          </div>

          <details
            class="group mt-4 rounded-xl border border-border bg-muted/30 px-3.5 py-3 text-sm [&_summary::-webkit-details-marker]:hidden"
          >
            <summary
              class="flex cursor-pointer list-none items-center gap-2 font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/20"
            >
              <Lock class="size-4 shrink-0 text-muted-foreground" />
              How your keys are stored
              <ChevronDown
                class="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
              />
            </summary>
            <p class="mt-2 text-xs leading-5 text-muted-foreground">
              Keys live in this browser's localStorage in plain text. Any script running on this
              origin — including a malicious extension — can read them. Use keys that are scoped,
              spend-limited, and easy to revoke. Avoid this on a shared or public machine.
            </p>
          </details>

          <div class="mt-4 flex flex-col gap-3">
            <div
              class="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <p class="text-sm font-medium">
                  {{ providerCount }} {{ providerCount === 1 ? "provider" : "providers" }}
                  <span class="text-muted-foreground">·</span>
                  {{ modelCount }} {{ modelCount === 1 ? "model" : "models" }}
                </p>
                <p class="mt-0.5 text-xs text-muted-foreground">
                  {{
                    providerCount
                      ? "Keys are sent only to the provider you choose."
                      : "Add at least one provider to start a conversation."
                  }}
                </p>
              </div>
              <Button class="sm:shrink-0" @click="openAddProvider">
                <Plus class="size-4" />
                Add provider
              </Button>
            </div>

            <div
              v-if="!providersStore.providers.length"
              class="rounded-xl border border-dashed border-input px-4 py-8 text-center"
            >
              <p class="text-sm font-medium">No providers yet</p>
              <p class="mx-auto mt-1 max-w-sm text-xs leading-5 text-muted-foreground">
                Use a preset like OpenAI, Anthropic or OpenRouter, or point a custom
                OpenAI-compatible entry at any endpoint.
              </p>
            </div>

            <ProviderCard
              v-for="provider in providersStore.providers"
              :key="provider.id"
              :provider="provider"
            />

            <p
              v-if="providerStatus"
              role="status"
              aria-live="polite"
              class="text-xs leading-5 text-muted-foreground"
            >
              {{ providerStatus }}
            </p>
          </div>
        </section>

        <!-- Defaults -->
        <section v-show="isVisible('defaults')" id="defaults" class="scroll-mt-28 lg:scroll-mt-16">
          <div>
            <h2 class="text-base font-semibold tracking-tight">Defaults</h2>
            <p class="mt-1 text-sm leading-6 text-muted-foreground">
              Applied to new chats. Any chat can override these individually.
            </p>
          </div>

          <div
            class="mt-4 flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-xs"
          >
            <div class="flex flex-col gap-1.5">
              <Label>Default model</Label>
              <ModelPicker
                :model-value="settingsStore.settings.defaultModel"
                aria-label="Default model"
                @update:model-value="(value: ModelRef) => settingsStore.setDefaultModel(value)"
              />
            </div>

            <div class="flex flex-col gap-1.5">
              <div class="flex items-center justify-between gap-2">
                <Label>Fallback model</Label>
                <Button
                  v-if="settingsStore.settings.fallbackModel"
                  variant="ghost"
                  size="sm"
                  class="h-7 px-2 text-xs text-muted-foreground"
                  @click="settingsStore.setFallbackModel(null)"
                >
                  Clear
                </Button>
              </div>
              <ModelPicker
                :model-value="settingsStore.settings.fallbackModel"
                aria-label="Fallback model"
                @update:model-value="(value: ModelRef) => settingsStore.setFallbackModel(value)"
              />
              <p class="text-xs leading-5 text-muted-foreground">
                If the selected model fails before producing any text — rate limits, outages, a
                blocked origin — retry once with this model.
              </p>
            </div>

            <div class="grid gap-3 sm:grid-cols-3">
              <div class="flex flex-col gap-1.5">
                <Label for="default-temperature">Temperature</Label>
                <Input
                  id="default-temperature"
                  v-model="temperature"
                  type="number"
                  placeholder="provider default"
                />
              </div>
              <div class="flex flex-col gap-1.5">
                <Label for="default-top-p">Top P</Label>
                <Input
                  id="default-top-p"
                  v-model="topP"
                  type="number"
                  placeholder="provider default"
                />
              </div>
              <div class="flex flex-col gap-1.5">
                <Label for="default-max-tokens">Max tokens</Label>
                <Input
                  id="default-max-tokens"
                  v-model="maxOutputTokens"
                  type="number"
                  placeholder="provider default"
                />
              </div>
            </div>

            <div class="flex flex-col gap-1.5">
              <Label for="default-system">System prompt</Label>
              <Textarea
                id="default-system"
                v-model="settingsStore.settings.defaults.systemPrompt"
                :rows="4"
                placeholder="Optional instructions sent with every chat"
              />
            </div>

            <div class="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
              <div class="flex flex-col gap-1.5">
                <Label for="context-limit">Context window (messages)</Label>
                <Input id="context-limit" v-model="contextLimit" type="number" min="0" />
                <p class="text-xs leading-5 text-muted-foreground">
                  How many recent messages to send with each request. 0 sends the whole
                  conversation.
                </p>
              </div>
              <div class="flex flex-col gap-1.5">
                <Label for="context-window">Model context size (tokens)</Label>
                <Input
                  id="context-window"
                  v-model="contextWindow"
                  type="number"
                  min="0"
                  placeholder="e.g. 128000"
                />
                <p class="text-xs leading-5 text-muted-foreground">
                  Optional. Powers the context-budget meter in chat settings; 0 hides it.
                </p>
              </div>
            </div>
          </div>
        </section>

        <!-- Prompts -->
        <section v-show="isVisible('prompts')" id="prompts" class="scroll-mt-28 lg:scroll-mt-16">
          <div>
            <h2 class="text-base font-semibold tracking-tight">Prompts</h2>
            <p class="mt-1 text-sm leading-6 text-muted-foreground">
              Reusable prompts available from the composer. They are inserted as text, so you can
              edit them before sending.
            </p>
          </div>

          <div
            class="mt-4 flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-xs"
          >
            <div class="flex flex-col gap-2">
              <Input
                v-model="promptTitle"
                placeholder="Title, e.g. Code review"
                aria-label="New prompt title"
              />
              <Textarea
                v-model="promptText"
                :rows="2"
                placeholder="Prompt text…"
                aria-label="New prompt text"
              />
              <div class="flex justify-end">
                <Button :disabled="!promptText.trim()" @click="addSavedPrompt">
                  <Plus class="size-4" />
                  Add prompt
                </Button>
              </div>
            </div>

            <p
              v-if="!settingsStore.settings.savedPrompts.length"
              class="rounded-lg border border-dashed border-input px-3 py-6 text-center text-xs text-muted-foreground"
            >
              No saved prompts yet. Add one to make it available in the composer.
            </p>

            <div
              v-for="prompt in settingsStore.settings.savedPrompts"
              :key="prompt.id"
              class="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3"
            >
              <div class="flex items-center gap-2">
                <Input
                  :model-value="prompt.title"
                  aria-label="Prompt title"
                  class="flex-1"
                  @update:model-value="settingsStore.updatePrompt(prompt.id, { title: $event })"
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="text-muted-foreground hover:text-destructive"
                  :aria-label="`Delete ${prompt.title}`"
                  title="Delete prompt"
                  @click="settingsStore.removePrompt(prompt.id)"
                >
                  <Trash2 class="size-4" />
                </Button>
              </div>
              <Textarea
                :model-value="prompt.prompt"
                :rows="2"
                aria-label="Prompt text"
                @update:model-value="settingsStore.updatePrompt(prompt.id, { prompt: $event })"
              />
            </div>
          </div>
        </section>

        <!-- Appearance -->
        <section
          v-show="isVisible('appearance')"
          id="appearance"
          class="scroll-mt-28 lg:scroll-mt-16"
        >
          <div>
            <h2 class="text-base font-semibold tracking-tight">Appearance</h2>
            <p class="mt-1 text-sm leading-6 text-muted-foreground">
              Theme and display preferences for this browser.
            </p>
          </div>

          <div
            class="mt-4 flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-xs"
          >
            <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <Label>Theme</Label>
              <div
                role="radiogroup"
                aria-label="Theme"
                class="grid grid-cols-3 gap-1 rounded-lg border border-border bg-muted/40 p-0.5 sm:w-64"
              >
                <button
                  v-for="option in themeOptions"
                  :key="option.value"
                  type="button"
                  role="radio"
                  :aria-checked="settingsStore.settings.theme === option.value"
                  class="flex min-h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25"
                  :class="
                    settingsStore.settings.theme === option.value
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  "
                  @click="settingsStore.setTheme(option.value)"
                >
                  <component :is="option.icon" class="size-3.5" />
                  {{ option.label }}
                </button>
              </div>
            </div>

            <div class="flex items-center justify-between gap-4 border-t border-border pt-4">
              <div>
                <Label for="send-on-enter">Enter sends the message</Label>
                <p class="mt-1 text-xs leading-5 text-muted-foreground">
                  When off, Ctrl/Cmd+Enter sends and Enter adds a new line.
                </p>
              </div>
              <Switch id="send-on-enter" v-model="settingsStore.settings.sendOnEnter" />
            </div>

            <div class="flex items-center justify-between gap-4 border-t border-border pt-4">
              <div>
                <Label for="show-usage">Show token usage</Label>
                <p class="mt-1 text-xs leading-5 text-muted-foreground">
                  Per-reply token counts and, when you set prices on a provider, cost estimates.
                </p>
              </div>
              <Switch id="show-usage" v-model="settingsStore.settings.showUsage" />
            </div>
          </div>
        </section>

        <!-- Data -->
        <section v-show="isVisible('data')" id="data" class="scroll-mt-28 lg:scroll-mt-16">
          <div>
            <h2 class="text-base font-semibold tracking-tight">Data</h2>
            <p class="mt-1 text-sm leading-6 text-muted-foreground">
              Everything lives in this browser. Export before clearing site data.
            </p>
          </div>

          <div
            class="mt-4 flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-xs"
          >
            <div class="flex items-center justify-between gap-4">
              <div>
                <Label for="include-keys">Include API keys in exports</Label>
                <p class="mt-1 text-xs leading-5 text-muted-foreground">
                  Off by default. An export with keys is as sensitive as the keys.
                </p>
              </div>
              <Switch id="include-keys" v-model="includeKeys" />
            </div>

            <div class="flex flex-wrap gap-2 border-t border-border pt-4">
              <Button variant="outline" @click="exportData">
                <Download class="size-4" />
                Export
              </Button>
              <Button variant="outline" @click="importInput?.click()">
                <Upload class="size-4" />
                Import
              </Button>
              <input
                ref="importInput"
                type="file"
                accept="application/json"
                class="hidden"
                @change="importData"
              />
            </div>

            <p
              v-if="dataStatus"
              role="status"
              aria-live="polite"
              class="text-xs leading-5 text-muted-foreground"
            >
              {{ dataStatus }}
            </p>

            <p class="border-t border-border pt-4 text-xs leading-5 text-muted-foreground">
              Looking for storage cleanup or reset tools?
              <button
                type="button"
                class="font-medium text-foreground underline underline-offset-4 hover:no-underline"
                @click="goTo('advanced')"
              >
                Open Advanced
              </button>
              .
            </p>
          </div>
        </section>

        <AdvancedSection v-show="isVisible('advanced')" />
        <ChangelogSection v-show="isVisible('changelog')" />
      </div>
    </div>
  </div>

  <AddProviderDialog v-model:open="addOpen" @added="onProviderAdded" />
</template>
