<script setup lang="ts">
import { computed } from "vue";
import Button from "@/components/ui/Button.vue";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import Label from "@/components/ui/Label.vue";
import Textarea from "@/components/ui/Textarea.vue";
import type { GenerationParams } from "@/lib/types";
import { estimateCost, formatCost, formatTokens, sumUsage } from "@/lib/usage";
import { useChatsStore } from "@/stores/chats";
import { useProvidersStore } from "@/stores/providers";
import { useSettingsStore } from "@/stores/settings";

const open = defineModel<boolean>("open", { default: false });

const chatsStore = useChatsStore();
const providersStore = useProvidersStore();
const settingsStore = useSettingsStore();

const defaults = computed(() => settingsStore.settings.defaults);

/** Chat-level spend, summed only where the provider reports usage. */
const usageSummary = computed(() => {
  const messages = chatsStore.messages;
  const totals = sumUsage(messages.map((message) => message.usage));

  let cost = 0;
  let hasCost = false;
  for (const message of messages) {
    if (!message.usage) continue;
    const pricing = message.model
      ? providersStore.byId(message.model.providerId)?.pricing
      : undefined;
    const messageCost = estimateCost(message.usage, pricing);
    if (messageCost === null) continue;
    cost += messageCost;
    hasCost = true;
  }

  return {
    input: formatTokens(totals.inputTokens),
    output: formatTokens(totals.outputTokens),
    cost: hasCost ? formatCost(cost) : null,
    any: totals.totalTokens > 0,
  };
});

/** The last request's input size is the best available proxy for context used. */
const contextUsed = computed(() => {
  const messages = chatsStore.messages;
  for (let index = messages.length - 1; index >= 0; index--) {
    const usage = messages[index]?.usage;
    if (usage && usage.inputTokens > 0) return usage.inputTokens;
  }
  return 0;
});

const contextWindow = computed(() => settingsStore.settings.contextWindow);

const contextPercent = computed(() =>
  contextWindow.value > 0
    ? Math.min(100, Math.round((contextUsed.value / contextWindow.value) * 100))
    : null,
);

const hasOverrides = computed(() => Object.keys(chatsStore.activeChat?.params ?? {}).length > 0);

/**
 * Overrides are stored sparsely: an empty field means "inherit the default",
 * so the placeholder shows what will actually be used.
 */
function override(key: keyof GenerationParams) {
  return computed({
    get: () => {
      const value = chatsStore.activeChat?.params[key];
      return value === undefined || value === null ? "" : String(value);
    },
    set: (raw: string) => {
      const chat = chatsStore.activeChat;
      if (!chat) return;

      const next = { ...chat.params };
      if (raw.trim() === "") {
        delete next[key];
      } else if (key === "systemPrompt") {
        next.systemPrompt = raw;
      } else {
        const parsed = Number(raw);
        if (Number.isNaN(parsed)) return;
        next[key] = parsed as never;
      }
      void chatsStore.setChatParams(chat.id, next);
    },
  });
}

const temperature = override("temperature");
const topP = override("topP");
const maxOutputTokens = override("maxOutputTokens");
const systemPrompt = override("systemPrompt");

const placeholder = (value: number | null, fallback: string) =>
  value === null ? fallback : String(value);

function clearOverrides() {
  const chat = chatsStore.activeChat;
  if (chat) void chatsStore.setChatParams(chat.id, {});
}
</script>

<template>
  <Dialog
    v-model:open="open"
    title="Chat settings"
    description="Overrides for this chat only. Leave a field empty to inherit the global default."
  >
    <div class="scrollbar-thin flex flex-col gap-5 overflow-y-auto">
      <div
        v-if="usageSummary.any || contextPercent !== null"
        class="rounded-lg border border-border bg-muted/30 p-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span class="font-medium">Usage in this chat</span>
          <span v-if="usageSummary.any" class="font-mono text-muted-foreground">
            ↑{{ usageSummary.input }} ↓{{ usageSummary.output }}
            <span v-if="usageSummary.cost"> · {{ usageSummary.cost }}</span>
          </span>
        </div>

        <template v-if="contextPercent !== null">
          <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              class="h-full rounded-full transition-[width] duration-300"
              :class="
                contextPercent >= 90
                  ? 'bg-destructive'
                  : contextPercent >= 70
                    ? 'bg-warning'
                    : 'bg-foreground/60'
              "
              :style="{ width: `${contextPercent}%` }"
            />
          </div>
          <p class="mt-1.5 text-[11px] leading-4 text-muted-foreground">
            Last request used ~{{ formatTokens(contextUsed) }} of
            {{ formatTokens(contextWindow) }} context tokens ({{ contextPercent }}%).
          </p>
        </template>
      </div>

      <div class="grid gap-3 sm:grid-cols-3">
        <div class="flex flex-col gap-1.5">
          <Label for="param-temperature">Temperature</Label>
          <Input
            id="param-temperature"
            v-model="temperature"
            type="number"
            :placeholder="placeholder(defaults.temperature, 'provider default')"
          />
        </div>
        <div class="flex flex-col gap-1.5">
          <Label for="param-top-p">Top P</Label>
          <Input
            id="param-top-p"
            v-model="topP"
            type="number"
            :placeholder="placeholder(defaults.topP, 'provider default')"
          />
        </div>
        <div class="flex flex-col gap-1.5">
          <Label for="param-max-tokens">Max tokens</Label>
          <Input
            id="param-max-tokens"
            v-model="maxOutputTokens"
            type="number"
            :placeholder="placeholder(defaults.maxOutputTokens, 'provider default')"
          />
        </div>
      </div>

      <div class="flex flex-col gap-1.5">
        <Label for="param-system">System prompt</Label>
        <Textarea
          id="param-system"
          v-model="systemPrompt"
          :rows="5"
          :placeholder="defaults.systemPrompt || 'No system prompt'"
        />
      </div>
    </div>

    <div
      class="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <Button
        variant="ghost"
        size="sm"
        class="justify-start text-muted-foreground"
        :disabled="!hasOverrides"
        @click="clearOverrides"
      >
        Clear overrides
      </Button>
      <Button size="sm" class="sm:min-w-24" @click="open = false">Done</Button>
    </div>
  </Dialog>
</template>
