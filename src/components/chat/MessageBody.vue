<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { initHighlighter, renderMarkdown } from "@/lib/markdown";
import { useSettingsStore } from "@/stores/settings";

const props = defineProps<{ content: string }>();

const settingsStore = useSettingsStore();

/**
 * Bumped once Shiki finishes loading so blocks rendered before it was ready
 * get re-highlighted. Module-level would be cleaner, but a ref per component
 * keeps the dependency explicit for Vue's reactivity.
 */
const highlighterReady = ref(false);

onMounted(() => {
  void initHighlighter().then(() => {
    highlighterReady.value = true;
  });
});

/**
 * Rendering Markdown plus Shiki for every streamed token is the expensive part
 * of a long reply. Coalesce deltas into ~60ms frames by default: the first
 * token still appears immediately, and the finished text is flushed on the
 * trailing edge. The interval is configurable in Advanced settings.
 */
const renderSource = ref(props.content);
let renderTimer: ReturnType<typeof setTimeout> | null = null;
let pending = props.content;

function flushRender() {
  renderTimer = null;
  renderSource.value = pending;
}

watch(
  () => props.content,
  (value) => {
    pending = value;
    // Show the first chunk right away rather than an empty bubble.
    if (!renderSource.value) {
      renderSource.value = value;
      return;
    }

    const throttle = Math.max(
      0,
      Number(settingsStore.settings.experimental.markdownThrottleMs) || 0,
    );
    if (throttle === 0) {
      renderSource.value = value;
      return;
    }
    renderTimer ??= setTimeout(flushRender, throttle);
  },
);

onUnmounted(() => {
  if (renderTimer) clearTimeout(renderTimer);
});

const html = computed(() => {
  // Touch the flag so the render re-runs when Shiki lands.
  void highlighterReady.value;
  return renderMarkdown(renderSource.value);
});

/**
 * Copy buttons are markup emitted by the renderer, not components, so they're
 * handled by delegation rather than a listener per block.
 */
async function onClick(event: MouseEvent) {
  const target = (event.target as HTMLElement | null)?.closest(".md-copy");
  if (!(target instanceof HTMLElement)) return;

  const code = target.dataset.code ?? "";
  try {
    await navigator.clipboard.writeText(code);
    const original = target.textContent;
    target.textContent = "Copied";
    setTimeout(() => {
      target.textContent = original;
    }, 1200);
  } catch {
    target.textContent = "Copy failed";
  }
}
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- markdown-it runs with html:false, so model output is escaped. -->
  <div class="md" @click="onClick" v-html="html" />
</template>
