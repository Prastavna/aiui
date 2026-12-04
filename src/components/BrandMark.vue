<script setup lang="ts">
import { cn } from "@/lib/utils";

const props = defineProps<{ class?: string }>();
</script>

<template>
  <span
    :class="
      cn(
        'grid size-9 shrink-0 place-items-center rounded-lg bg-foreground text-background shadow-xs',
        props.class,
      )
    "
    aria-hidden="true"
  >
    <svg viewBox="0 0 24 24" class="h-2/3 w-2/3" fill="currentColor" aria-hidden="true">
      <path d="M8 3h8a5 5 0 0 1 5 5v4a5 5 0 0 1-5 5h-4l-4 3.5V17a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5Z" />
    </svg>
  </span>
</template>
