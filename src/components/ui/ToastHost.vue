<script setup lang="ts">
import { X } from "lucide-vue-next";
import { activeToast, dismissToast, pauseToast, resumeToast, runToastAction } from "@/lib/toast";
</script>

<template>
  <div
    class="pointer-events-none fixed inset-x-0 bottom-[calc(7.25rem+env(safe-area-inset-bottom))] z-50 flex justify-center px-4"
    role="status"
    aria-live="polite"
    aria-atomic="true"
  >
    <Transition
      enter-active-class="transition duration-200 ease-out"
      leave-active-class="transition duration-150 ease-in"
      enter-from-class="translate-y-2 opacity-0"
      leave-to-class="translate-y-1 opacity-0"
    >
      <div
        v-if="activeToast"
        class="pointer-events-auto flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded-xl bg-foreground py-2 pr-1.5 pl-3.5 text-sm text-background shadow-lg"
        @mouseenter="pauseToast"
        @mouseleave="resumeToast"
        @focusin="pauseToast"
        @focusout="resumeToast"
      >
        <span class="min-w-0 truncate">{{ activeToast.message }}</span>
        <button
          v-if="activeToast.action"
          type="button"
          class="shrink-0 rounded-md px-1.5 py-1 font-semibold underline decoration-current/40 underline-offset-4 outline-none transition-colors hover:decoration-current focus-visible:ring-[3px] focus-visible:ring-background/40"
          aria-keyshortcuts="Control+Z Meta+Z"
          @click="runToastAction"
        >
          {{ activeToast.action.label }}
        </button>
        <button
          type="button"
          class="ml-0.5 flex size-7 shrink-0 items-center justify-center rounded-md text-background/60 transition-colors outline-none hover:bg-background/10 hover:text-background focus-visible:ring-[3px] focus-visible:ring-background/30"
          aria-label="Dismiss notification"
          @click="dismissToast"
        >
          <X class="size-3.5" />
        </button>
      </div>
    </Transition>
  </div>
</template>
