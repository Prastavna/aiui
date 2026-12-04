<script setup lang="ts">
import {
  Download,
  MessageSquare,
  MessageSquarePlus,
  Moon,
  Pin,
  Search,
  Settings,
  Sun,
} from "lucide-vue-next";
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from "reka-ui";
import { type Component, computed, nextTick, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { listMessages } from "@/lib/db";
import { chatToMarkdown, downloadText, exportFileName } from "@/lib/export";
import { closePalette, paletteOpen } from "@/lib/palette";
import { showToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useChatsStore } from "@/stores/chats";
import { useSettingsStore } from "@/stores/settings";

const router = useRouter();
const chatsStore = useChatsStore();
const settingsStore = useSettingsStore();

const query = ref("");
const activeIndex = ref(0);
const searchInput = ref<HTMLInputElement | null>(null);
const list = ref<HTMLElement | null>(null);

interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  icon: Component;
  run: () => void | Promise<void>;
}

const open = computed({
  get: () => paletteOpen.value,
  set: (value: boolean) => {
    paletteOpen.value = value;
  },
});

async function newChat() {
  closePalette();
  const chat = await chatsStore.createChat();
  await router.push(`/chat/${chat.id}`);
}

async function exportActiveChat() {
  const chat = chatsStore.activeChat;
  if (!chat) return;
  closePalette();
  try {
    const messages = await listMessages(chat.id);
    downloadText(exportFileName(chat.title, "md"), chatToMarkdown(chat, messages));
    showToast("Chat exported as Markdown");
  } catch (error) {
    showToast(
      `Couldn't export this chat: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const actions = computed<PaletteItem[]>(() => {
  const items: PaletteItem[] = [
    {
      id: "new-chat",
      label: "New chat",
      hint: "⌘⇧O",
      icon: MessageSquarePlus,
      run: newChat,
    },
    {
      id: "settings",
      label: "Open settings",
      icon: Settings,
      run: async () => {
        closePalette();
        await router.push("/settings");
      },
    },
    {
      id: "theme",
      label: settingsStore.isDark ? "Switch to light mode" : "Switch to dark mode",
      icon: settingsStore.isDark ? Sun : Moon,
      run: () => {
        settingsStore.toggleTheme();
        closePalette();
      },
    },
  ];

  if (chatsStore.activeChat && chatsStore.messages.length) {
    items.push({
      id: "export-chat",
      label: "Export this chat as Markdown",
      icon: Download,
      run: exportActiveChat,
    });
  }

  return items;
});

const chatItems = computed<PaletteItem[]>(() => {
  const needle = query.value.trim().toLowerCase();
  return chatsStore.chats
    .filter((chat) => !needle || chat.title.toLowerCase().includes(needle))
    .slice(0, 8)
    .map((chat) => ({
      id: `chat:${chat.id}`,
      label: chat.title,
      hint: chat.pinned ? "Pinned" : "Chat",
      icon: chat.pinned ? Pin : MessageSquare,
      run: async () => {
        closePalette();
        await router.push(`/chat/${chat.id}`);
      },
    }));
});

const items = computed<PaletteItem[]>(() => {
  const needle = query.value.trim().toLowerCase();
  const matchingActions = needle
    ? actions.value.filter((action) => action.label.toLowerCase().includes(needle))
    : actions.value;
  return [...matchingActions, ...chatItems.value];
});

const activeId = computed(() => {
  const item = items.value[activeIndex.value];
  return item ? `palette-${item.id}` : undefined;
});

function scrollActiveIntoView() {
  void nextTick(() => {
    list.value
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex.value}"]`)
      ?.scrollIntoView({ block: "nearest" });
  });
}

function move(delta: number) {
  const count = items.value.length;
  if (!count) return;
  activeIndex.value = (activeIndex.value + delta + count) % count;
  scrollActiveIntoView();
}

function choose(item: PaletteItem | undefined) {
  if (item) void item.run();
}

function onKeydown(event: KeyboardEvent) {
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      move(1);
      break;
    case "ArrowUp":
      event.preventDefault();
      move(-1);
      break;
    case "Enter":
      event.preventDefault();
      choose(items.value[activeIndex.value]);
      break;
    case "Escape":
      closePalette();
      break;
  }
}

async function onOpenAutoFocus(event: Event) {
  // Focus the search field rather than the content container.
  event.preventDefault();
  await nextTick();
  searchInput.value?.focus();
}

watch(open, async (isOpen) => {
  if (!isOpen) {
    query.value = "";
    return;
  }
  activeIndex.value = 0;
  await nextTick();
  searchInput.value?.focus();
});

watch(query, () => {
  activeIndex.value = 0;
});

// Keep the highlight in range as the list shrinks under the query.
watch(
  () => items.value.length,
  (count) => {
    if (activeIndex.value >= count) activeIndex.value = Math.max(0, count - 1);
  },
);
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
      <DialogContent
        class="fixed inset-x-3 top-[12vh] z-50 mx-auto flex max-h-[70dvh] w-auto max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl outline-none sm:inset-x-auto sm:left-1/2 sm:w-full sm:-translate-x-1/2"
        @open-auto-focus="onOpenAutoFocus"
      >
        <DialogTitle class="sr-only">Command palette</DialogTitle>

        <div class="flex items-center gap-2 border-b border-border px-3">
          <Search class="size-4 shrink-0 text-muted-foreground" />
          <input
            ref="searchInput"
            v-model="query"
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-label="Search chats or commands"
            :aria-controls="items.length ? 'palette-results' : undefined"
            :aria-expanded="true"
            :aria-activedescendant="activeId"
            placeholder="Search chats or run a command…"
            autocomplete="off"
            spellcheck="false"
            class="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            @keydown="onKeydown"
          />
          <kbd
            class="hidden rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground sm:block"
          >
            esc
          </kbd>
        </div>

        <ul
          v-if="items.length"
          id="palette-results"
          ref="list"
          role="listbox"
          aria-label="Commands and chats"
          class="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-1.5"
        >
          <li
            v-for="(item, index) in items"
            :id="`palette-${item.id}`"
            :key="item.id"
            role="option"
            :aria-selected="index === activeIndex"
            :data-index="index"
            :class="
              cn(
                'flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm select-none',
                index === activeIndex
                  ? 'bg-accent text-accent-foreground'
                  : 'text-popover-foreground',
              )
            "
            @mousedown.prevent
            @pointermove="activeIndex = index"
            @click="choose(item)"
          >
            <component
              :is="item.icon"
              class="size-4 shrink-0"
              :class="index === activeIndex ? 'opacity-90' : 'text-muted-foreground'"
            />
            <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
            <span
              v-if="item.hint"
              class="shrink-0 text-[11px] text-muted-foreground"
              :class="index === activeIndex && 'text-accent-foreground/70'"
            >
              {{ item.hint }}
            </span>
          </li>
        </ul>

        <p v-else class="px-4 py-10 text-center text-sm text-muted-foreground">
          No commands or chats match “{{ query.trim() }}”.
        </p>

        <div
          class="hidden items-center justify-between border-t border-border px-3 py-2 text-[11px] text-muted-foreground sm:flex"
        >
          <span>{{ items.length }} {{ items.length === 1 ? "result" : "results" }}</span>
          <span class="flex items-center gap-2">
            <span><kbd class="font-sans">↑↓</kbd> navigate</span>
            <span><kbd class="font-sans">↵</kbd> open</span>
          </span>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
