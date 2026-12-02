<script setup lang="ts">
import { Check, ChevronDown, Search, X } from "lucide-vue-next";
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from "reka-ui";
import { computed, nextTick, ref, useId, watch } from "vue";
import type { ModelRef } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useProvidersStore } from "@/stores/providers";

const props = defineProps<{
  modelValue: ModelRef | null;
  class?: string;
  ariaLabel?: string;
}>();
const emit = defineEmits<{ "update:modelValue": [value: ModelRef] }>();

const providersStore = useProvidersStore();

interface ModelOption {
  value: string;
  modelId: string;
  providerLabel: string;
  /** Lower-cased haystack so filtering can match either side of the pair. */
  search: string;
}

/** Encoded as providerId::modelId so a flat, searchable list can round-trip a pair. */
const options = computed<ModelOption[]>(() =>
  providersStore.availableModels.map((entry) => ({
    value: `${entry.providerId}::${entry.modelId}`,
    modelId: entry.modelId,
    providerLabel: entry.providerLabel,
    search: `${entry.modelId} ${entry.providerLabel} ${entry.providerId}`.toLowerCase(),
  })),
);

/** The provider suffix is noise when there is only one provider. */
const showProvider = computed(
  () => new Set(options.value.map((option) => option.providerLabel)).size > 1,
);

const selectedValue = computed(() =>
  props.modelValue ? `${props.modelValue.providerId}::${props.modelValue.modelId}` : null,
);

const triggerLabel = computed(
  () =>
    props.modelValue?.modelId ?? (options.value.length ? "Select a model" : "No models available"),
);

const open = ref(false);
const query = ref("");
const activeIndex = ref(0);
const searchInput = ref<HTMLInputElement | null>(null);
const list = ref<HTMLElement | null>(null);
const listId = useId();

const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  if (!needle) return options.value;
  return options.value.filter((option) => option.search.includes(needle));
});

const activeOption = computed(() => filtered.value[activeIndex.value]);
const activeId = computed(() =>
  activeOption.value ? `${listId}-option-${activeIndex.value}` : undefined,
);

function parse(value: string): ModelRef | null {
  const separator = value.indexOf("::");
  if (separator === -1) return null;
  return {
    providerId: value.slice(0, separator),
    modelId: value.slice(separator + 2),
  };
}

function scrollActiveIntoView() {
  void nextTick(() => {
    list.value
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex.value}"]`)
      ?.scrollIntoView({ block: "nearest" });
  });
}

function move(delta: number) {
  const count = filtered.value.length;
  if (!count) return;
  activeIndex.value = (activeIndex.value + delta + count) % count;
  scrollActiveIntoView();
}

function choose(option: ModelOption | undefined) {
  if (!option) return;
  const model = parse(option.value);
  open.value = false;
  if (model) emit("update:modelValue", model);
}

/**
 * The trigger is a button, so opening moves focus into the search field.
 * Popover's own auto-focus lands on the content container, which is not
 * useful for typing; redirect it here. On touch devices that would summon the
 * keyboard and cover the list before the user has asked to search.
 */
function onOpenAutoFocus(event: Event) {
  event.preventDefault();
  if (window.matchMedia("(min-width: 640px) and (pointer: fine)").matches) {
    void nextTick(() => searchInput.value?.focus());
  }
}

function onSearchKeydown(event: KeyboardEvent) {
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      move(1);
      break;
    case "ArrowUp":
      event.preventDefault();
      move(-1);
      break;
    case "Home":
      event.preventDefault();
      activeIndex.value = 0;
      scrollActiveIntoView();
      break;
    case "End":
      event.preventDefault();
      activeIndex.value = Math.max(0, filtered.value.length - 1);
      scrollActiveIntoView();
      break;
    case "Enter":
      event.preventDefault();
      choose(activeOption.value);
      break;
    case "Escape":
      // First Escape clears a filter; a second one dismisses the picker.
      // Stopping propagation keeps the popover layer from closing on the same key.
      event.preventDefault();
      if (query.value) {
        query.value = "";
        activeIndex.value = 0;
      } else {
        open.value = false;
      }
      break;
    case "Tab":
      open.value = false;
      break;
  }
}

// Open on the model in use, so Enter keeps it or arrows start from there.
watch(open, async (isOpen) => {
  if (!isOpen) {
    query.value = "";
    return;
  }
  await nextTick();
  const index = filtered.value.findIndex((option) => option.value === selectedValue.value);
  activeIndex.value = index === -1 ? 0 : index;
  scrollActiveIntoView();
});

watch(query, () => {
  activeIndex.value = 0;
});

// Keep the highlight in range when filtering shrinks the list.
watch(
  () => filtered.value.length,
  (count) => {
    if (activeIndex.value >= count) activeIndex.value = Math.max(0, count - 1);
  },
);
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverAnchor as-child>
      <button
        type="button"
        :disabled="!options.length"
        :aria-label="props.ariaLabel ?? 'Model'"
        aria-haspopup="listbox"
        :aria-expanded="open"
        :aria-controls="open && options.length ? listId : undefined"
        :class="
          cn(
            'flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-xs transition-[color,box-shadow,border-color] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50',
            props.class,
          )
        "
        @click="open = !open"
        @keydown.tab="open = false"
      >
        <span class="truncate text-left">{{ triggerLabel }}</span>
        <ChevronDown
          class="size-4 shrink-0 opacity-50 transition-transform duration-150"
          :class="open && 'rotate-180'"
        />
      </button>
    </PopoverAnchor>

    <PopoverPortal>
      <PopoverContent
        align="start"
        :side-offset="6"
        :collision-padding="12"
        class="z-50 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none"
        :style="{ width: 'clamp(17rem, var(--reka-popper-anchor-width), 30rem)' }"
        @open-auto-focus="onOpenAutoFocus"
      >
        <div class="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <Search class="size-4 shrink-0 text-muted-foreground" />
          <input
            ref="searchInput"
            v-model="query"
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-label="Search models"
            :aria-controls="filtered.length ? listId : undefined"
            :aria-expanded="open"
            :aria-activedescendant="activeId"
            placeholder="Search models…"
            autocomplete="off"
            spellcheck="false"
            class="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            @keydown="onSearchKeydown"
          />
          <button
            v-if="query"
            type="button"
            class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            aria-label="Clear search"
            @click="query = ''"
          >
            <X class="size-3.5" />
          </button>
        </div>

        <ul
          v-if="filtered.length"
          :id="listId"
          ref="list"
          role="listbox"
          aria-label="Models"
          class="scrollbar-thin max-h-[min(20rem,50vh)] overflow-y-auto p-1.5"
        >
          <li
            v-for="(option, index) in filtered"
            :id="`${listId}-option-${index}`"
            :key="option.value"
            role="option"
            :aria-selected="option.value === selectedValue"
            :data-index="index"
            class="flex cursor-default items-center gap-2 rounded-md py-2 pr-2 pl-2 text-sm select-none"
            :class="
              index === activeIndex ? 'bg-accent text-accent-foreground' : 'text-popover-foreground'
            "
            @mousedown.prevent
            @pointermove="activeIndex = index"
            @click="choose(option)"
          >
            <Check
              class="size-3.5 shrink-0"
              :class="option.value === selectedValue ? 'opacity-100' : 'opacity-0'"
            />
            <span class="min-w-0 flex-1 truncate" :title="option.modelId">
              {{ option.modelId }}
            </span>
            <span
              v-if="showProvider"
              class="shrink-0 text-xs text-muted-foreground"
              :class="index === activeIndex && 'text-accent-foreground/70'"
            >
              {{ option.providerLabel }}
            </span>
          </li>
        </ul>

        <p v-else class="px-3 py-8 text-center text-sm text-muted-foreground">
          No models match “{{ query.trim() }}”.
        </p>

        <div
          v-if="filtered.length"
          class="hidden items-center justify-between border-t border-border px-3 py-2 text-[11px] text-muted-foreground sm:flex"
        >
          <span> {{ filtered.length }} {{ filtered.length === 1 ? "model" : "models" }} </span>
          <span class="flex items-center gap-2">
            <span><kbd class="font-sans">↑↓</kbd> navigate</span>
            <span><kbd class="font-sans">↵</kbd> select</span>
          </span>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
