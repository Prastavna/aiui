<script setup lang="ts">
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  Code2,
  Command,
  FileText,
  Lightbulb,
  Mail,
  Menu,
  Search,
  SlidersHorizontal,
  SquarePen,
  X,
} from "lucide-vue-next";
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import BrandMark from "@/components/BrandMark.vue";
import Composer from "@/components/chat/Composer.vue";
import MessageItem from "@/components/chat/MessageItem.vue";
import ModelPicker from "@/components/chat/ModelPicker.vue";
import ParamsPanel from "@/components/chat/ParamsPanel.vue";
import Button from "@/components/ui/Button.vue";
import { openPalette } from "@/lib/palette";
import { describeNoModels } from "@/lib/providers/availability";
import { nativePdfLimits, supportsNativePdf } from "@/lib/providers/capabilities";
import { takeShareIntent } from "@/lib/share";
import { showToast } from "@/lib/toast";
import type { Attachment, ModelRef } from "@/lib/types";
import { useChatsStore } from "@/stores/chats";
import { useProvidersStore } from "@/stores/providers";
import { useSettingsStore } from "@/stores/settings";

defineEmits<{ "toggle-sidebar": [] }>();

const route = useRoute();
const router = useRouter();
const chatsStore = useChatsStore();
const providersStore = useProvidersStore();
const settingsStore = useSettingsStore();

const scroller = ref<HTMLElement | null>(null);
const composer = ref<{ fill: (text: string) => void; focus: () => void } | null>(null);
const paramsOpen = ref(false);

/** In-conversation find, separate from the sidebar's history search. */
const findOpen = ref(false);
const findQuery = ref("");
const findInput = ref<HTMLInputElement | null>(null);
const findIndex = ref(0);
const highlightedId = ref<string | null>(null);

/**
 * Reading pulls the eye to the thread, writing to the composer. On desktop the
 * composer is one click away otherwise; on phones focusing it would raise the
 * keyboard and cover the messages.
 */
function focusComposerOnDesktop() {
  if (window.matchMedia("(min-width: 768px) and (pointer: fine)").matches) {
    composer.value?.focus();
  }
}

/** Cleared whenever the user scrolls away, so streaming doesn't yank them back. */
const pinnedToBottom = ref(true);

const hasProviders = computed(() => providersStore.availableModels.length > 0);

/** Names what's missing whenever the composer is blocked. */
const noModelsReason = computed(() =>
  hasProviders.value ? null : describeNoModels(providersStore.providers),
);

const currentModel = computed<ModelRef | null>(
  () => chatsStore.activeChat?.model ?? settingsStore.settings.defaultModel ?? null,
);

const modelLabel = computed(() => providersStore.labelFor(currentModel.value));

/** Native PDF is only offered for direct providers whose SDK model accepts it. */
const nativePdfSupported = computed(() => {
  const provider = currentModel.value
    ? providersStore.byId(currentModel.value.providerId)
    : undefined;
  return provider ? supportsNativePdf(provider.protocol) : false;
});

const nativePdfLimit = computed(() => {
  const provider = currentModel.value
    ? providersStore.byId(currentModel.value.providerId)
    : undefined;
  return provider ? nativePdfLimits(provider.protocol) : null;
});

/** The setup checklist starts where the user actually is. */
const setupSteps = computed(() =>
  providersStore.providers.length
    ? ["Enter your API key", "Enable the provider", "Fetch models"]
    : ["Add a provider", "Paste your key", "Fetch models"],
);

/** Starter prompts write directly into the composer, leaving the caret ready. */
const suggestions = [
  {
    icon: Lightbulb,
    title: "Explain a concept",
    hint: "Break down something complex",
    prompt: "Explain how ... works, with a simple analogy.",
  },
  {
    icon: Code2,
    title: "Debug an error",
    hint: "Trace a bug to its cause",
    prompt: "Help me debug this error:\n\n",
  },
  {
    icon: FileText,
    title: "Summarize a document",
    hint: "Pull out the key takeaways",
    prompt: "Summarize the following and list the key takeaways:\n\n",
  },
  {
    icon: Mail,
    title: "Draft a message",
    hint: "Write it in your voice",
    prompt: "Draft a professional message that ",
  },
];

function useSuggestion(prompt: string) {
  composer.value?.fill(prompt);
}

watch(
  () => route.params.id,
  async (id) => {
    paramsOpen.value = false;
    closeFind();
    if (typeof id === "string") await chatsStore.openChat(id);
    else {
      chatsStore.activeId = null;
      chatsStore.messages = [];
    }
    await nextTick();
    scrollToBottom("auto");
    focusComposerOnDesktop();
  },
  { immediate: true },
);

// Follow the stream only while the user is still parked at the bottom, and
// only when automatic scrolling is enabled in Advanced settings.
watch(
  () => chatsStore.messages.map((message) => message.content).join(""),
  async () => {
    if (!pinnedToBottom.value || !settingsStore.settings.experimental.autoScroll) return;
    await nextTick();
    scrollToBottom("auto");
  },
);

function scrollToBottom(behavior: ScrollBehavior = "smooth") {
  const element = scroller.value;
  if (element) element.scrollTo({ top: element.scrollHeight, behavior });
  pinnedToBottom.value = true;
}

function onScroll() {
  const element = scroller.value;
  if (!element) return;
  const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
  pinnedToBottom.value = distance < 80;
}

const findMatches = computed(() => {
  const needle = findQuery.value.trim().toLowerCase();
  if (!needle) return [];
  return chatsStore.messages
    .filter((message) => message.content.toLowerCase().includes(needle))
    .map((message) => message.id);
});

const findPosition = computed(() => (findMatches.value.length ? findIndex.value + 1 : 0));

function scrollToMessage(id: string | null) {
  if (!id) return;
  void nextTick(() => {
    scroller.value
      ?.querySelector(`[data-message-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  });
}

async function openFind() {
  findOpen.value = true;
  await nextTick();
  findInput.value?.focus();
  findInput.value?.select();

  const id = findMatches.value[0] ?? null;
  highlightedId.value = id;
  scrollToMessage(id);
}

function closeFind() {
  findOpen.value = false;
  findQuery.value = "";
  findIndex.value = 0;
  highlightedId.value = null;
}

function stepFind(delta: number) {
  const count = findMatches.value.length;
  if (!count) return;
  findIndex.value = (findIndex.value + delta + count) % count;
  const id = findMatches.value[findIndex.value] ?? null;
  highlightedId.value = id;
  scrollToMessage(id);
}

watch(findQuery, () => {
  findIndex.value = 0;
  const id = findMatches.value[0] ?? null;
  highlightedId.value = findOpen.value ? id : null;
  if (findOpen.value) scrollToMessage(id);
});

// Streaming can add a match while the bar is open; keep the cursor in range.
watch(findMatches, (matches) => {
  if (!matches.length) {
    findIndex.value = 0;
    highlightedId.value = null;
    return;
  }
  if (findIndex.value >= matches.length) findIndex.value = matches.length - 1;
  if (findOpen.value) highlightedId.value = matches[findIndex.value] ?? null;
});

function onWindowKeydown(event: KeyboardEvent) {
  const modifier = event.metaKey || event.ctrlKey;
  if (!modifier || event.shiftKey || event.key.toLowerCase() !== "f") return;
  event.preventDefault();
  if (findOpen.value) {
    findInput.value?.focus();
    findInput.value?.select();
  } else {
    void openFind();
  }
}

onMounted(async () => {
  window.addEventListener("keydown", onWindowKeydown);

  // Another app shared text into the PWA; drop it into the composer unsent.
  const intent = takeShareIntent();
  if (!intent) return;
  await nextTick();
  composer.value?.fill(intent.prompt);
  showToast("Shared content added to your message");
});

onUnmounted(() => window.removeEventListener("keydown", onWindowKeydown));

async function onSend(text: string, attachments: Attachment[]) {
  const isNew = !chatsStore.activeChat;
  pinnedToBottom.value = true;
  await chatsStore.send(text, attachments);
  // Land on the chat's own URL so reloads and back/forward work.
  if (isNew && chatsStore.activeId) {
    await router.replace(`/chat/${chatsStore.activeId}`);
  }
}

async function onDeleteMessage(id: string) {
  const message = await chatsStore.deleteMessage(id);
  if (!message) return;
  showToast("Message deleted", {
    label: "Undo",
    run: () => chatsStore.restoreMessage(message),
  });
}

async function onModelChange(model: ModelRef) {
  if (chatsStore.activeChat) {
    await chatsStore.setChatModel(chatsStore.activeChat.id, model);
  } else {
    settingsStore.setDefaultModel(model);
  }
}

async function newChat() {
  const chat = await chatsStore.createChat();
  await router.push(`/chat/${chat.id}`);
}
</script>

<template>
  <header
    class="flex min-h-14 shrink-0 items-center gap-2 border-b border-border bg-background/90 px-2.5 pt-safe backdrop-blur sm:px-4"
  >
    <Button
      data-sidebar-toggle
      variant="ghost"
      size="icon-sm"
      class="size-11 md:hidden"
      aria-label="Open chat history"
      @click="$emit('toggle-sidebar')"
    >
      <Menu class="size-4" />
    </Button>

    <ModelPicker
      :model-value="currentModel"
      class="min-w-0 max-w-[15rem] flex-1 sm:max-w-72 sm:flex-none"
      @update:model-value="onModelChange"
    />

    <div class="ml-auto flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        class="size-11 md:size-9"
        title="Command palette (⌘K)"
        aria-label="Command palette"
        @click="openPalette"
      >
        <Command class="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        class="size-11 md:size-9"
        title="New chat"
        aria-label="New chat"
        @click="newChat"
      >
        <SquarePen class="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        class="size-11 md:size-9"
        title="Chat settings"
        aria-label="Chat settings"
        :disabled="!chatsStore.activeChat"
        @click="paramsOpen = true"
      >
        <SlidersHorizontal class="size-4" />
      </Button>
    </div>
  </header>

  <div
    v-if="findOpen"
    class="flex shrink-0 items-center gap-1.5 border-b border-border bg-background px-2.5 py-2 sm:px-4"
  >
    <Search class="ml-1 size-4 shrink-0 text-muted-foreground" />
    <input
      ref="findInput"
      v-model="findQuery"
      type="text"
      placeholder="Find in conversation…"
      aria-label="Find in conversation"
      class="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-sm outline-none transition-[color,box-shadow,border-color] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20"
      @keydown.enter.prevent="stepFind($event.shiftKey ? -1 : 1)"
      @keydown.esc.prevent="closeFind"
    />
    <span class="min-w-12 text-center text-xs tabular-nums text-muted-foreground">
      {{ findQuery.trim() ? `${findPosition} / ${findMatches.length}` : "0 / 0" }}
    </span>
    <Button
      variant="ghost"
      size="icon-sm"
      class="size-9"
      :disabled="!findMatches.length"
      title="Previous match"
      aria-label="Previous match"
      @click="stepFind(-1)"
    >
      <ChevronUp class="size-4" />
    </Button>
    <Button
      variant="ghost"
      size="icon-sm"
      class="size-9"
      :disabled="!findMatches.length"
      title="Next match"
      aria-label="Next match"
      @click="stepFind(1)"
    >
      <ChevronDown class="size-4" />
    </Button>
    <Button
      variant="ghost"
      size="icon-sm"
      class="size-9"
      title="Close find"
      aria-label="Close find"
      @click="closeFind"
    >
      <X class="size-4" />
    </Button>
  </div>

  <div class="relative min-h-0 flex-1">
    <div ref="scroller" class="scrollbar-thin h-full overflow-y-auto" @scroll="onScroll">
      <div class="mx-auto flex min-h-full max-w-3xl flex-col px-4 sm:px-6">
        <!-- Empty states: no providers configured vs. an empty chat. -->
        <div
          v-if="!chatsStore.messages.length"
          class="relative flex flex-1 flex-col items-center justify-center overflow-hidden py-10 text-center"
        >
          <div class="hero-grid pointer-events-none absolute inset-0" aria-hidden="true" />

          <div class="relative flex w-full flex-col items-center">
            <template v-if="!hasProviders">
              <BrandMark class="size-12 rounded-2xl" />

              <h1 class="mt-5 text-xl font-semibold tracking-tight sm:text-2xl">
                {{
                  providersStore.providers.length
                    ? "Finish setting up your model"
                    : "Set up your first model"
                }}
              </h1>
              <p class="mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
                {{ noModelsReason }}
                {{
                  providersStore.providers.length
                    ? "Add a key or enable a provider in settings."
                    : "Add a provider, paste a key, and fetch its models."
                }}
              </p>

              <ol class="mt-6 grid w-full max-w-md gap-2 text-left sm:grid-cols-3">
                <li
                  v-for="(step, index) in setupSteps"
                  :key="step"
                  class="rounded-xl border border-border bg-card/70 p-3 backdrop-blur-sm"
                >
                  <span class="font-mono text-[10px] text-muted-foreground">
                    0{{ index + 1 }}
                  </span>
                  <p class="mt-1 text-xs font-medium">{{ step }}</p>
                </li>
              </ol>

              <Button class="mt-6" @click="router.push('/settings')"> Open settings </Button>
              <p class="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
                Keys stay in this browser and are sent directly to the provider.
              </p>
            </template>

            <template v-else>
              <BrandMark class="size-12 rounded-2xl" />

              <h1 class="mt-5 text-xl font-semibold tracking-tight sm:text-2xl">
                What's on your mind?
              </h1>
              <p class="mt-2 max-w-sm text-sm text-muted-foreground">
                Chatting with <span class="font-medium text-foreground">{{ modelLabel }}</span>
              </p>

              <div class="mt-8 grid w-full max-w-2xl gap-2 text-left sm:grid-cols-2">
                <button
                  v-for="suggestion in suggestions"
                  :key="suggestion.title"
                  type="button"
                  class="group flex min-h-[76px] items-start gap-3 rounded-xl border border-border bg-card p-3.5 text-left shadow-xs transition-[border-color,background-color,box-shadow] duration-150 outline-none hover:border-foreground/25 hover:shadow-sm focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20"
                  @click="useSuggestion(suggestion.prompt)"
                >
                  <span
                    class="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/50 text-muted-foreground transition-colors group-hover:border-foreground/20 group-hover:text-foreground"
                  >
                    <component :is="suggestion.icon" class="size-4" />
                  </span>
                  <span class="min-w-0">
                    <span class="block text-sm font-medium">{{ suggestion.title }}</span>
                    <span class="mt-0.5 block text-xs leading-5 text-muted-foreground">
                      {{ suggestion.hint }}
                    </span>
                  </span>
                </button>
              </div>

              <p class="mt-4 text-xs text-muted-foreground">Pick a starter or type below.</p>
            </template>
          </div>
        </div>

        <MessageItem
          v-for="(message, index) in chatsStore.messages"
          :key="message.id"
          :message="message"
          :streaming="chatsStore.streamingMessageId === message.id"
          :can-continue="index === chatsStore.messages.length - 1"
          :highlighted="message.id === highlightedId"
          @regenerate="chatsStore.regenerate"
          @select-variant="chatsStore.selectVariant"
          @continue="chatsStore.continueMessage"
          @delete="onDeleteMessage"
          @edit="chatsStore.editAndResend"
        />

        <div class="h-6" />
      </div>
    </div>

    <Transition
      enter-active-class="transition duration-150 ease-out"
      leave-active-class="transition duration-100 ease-in"
      enter-from-class="translate-y-1 opacity-0"
      leave-to-class="translate-y-1 opacity-0"
    >
      <button
        v-if="!pinnedToBottom"
        type="button"
        class="absolute right-4 bottom-4 z-10 flex size-10 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground shadow-md transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/25 sm:right-6"
        aria-label="Jump to latest message"
        @click="scrollToBottom()"
      >
        <ArrowDown class="size-4" />
      </button>
    </Transition>
  </div>

  <Composer
    ref="composer"
    :draft-key="chatsStore.activeId"
    :streaming="chatsStore.streaming"
    :disabled="!hasProviders"
    :disabled-reason="noModelsReason"
    :native-pdf-supported="nativePdfSupported"
    :native-pdf-limit="nativePdfLimit"
    @send="onSend"
    @stop="chatsStore.stop()"
  />

  <p class="sr-only" aria-live="polite">
    {{ chatsStore.streaming ? "Assistant is replying" : "" }}
  </p>

  <ParamsPanel v-model:open="paramsOpen" />
</template>
