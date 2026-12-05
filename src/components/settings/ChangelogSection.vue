<script setup lang="ts">
import { ChevronDown, ScrollText } from "lucide-vue-next";
import { computed, ref } from "vue";
import Button from "@/components/ui/Button.vue";
import { CHANGELOG_RELEASES, LATEST_CHANGELOG_VERSION, inlineSegments } from "@/lib/changelog";
import { useSettingsStore } from "@/stores/settings";

const settingsStore = useSettingsStore();

const unread = computed(
  () =>
    LATEST_CHANGELOG_VERSION !== null &&
    settingsStore.settings.changelogSeenVersion !== LATEST_CHANGELOG_VERSION,
);

const openReleases = ref<Record<string, boolean>>(
  CHANGELOG_RELEASES[0] ? { [CHANGELOG_RELEASES[0].version]: true } : {},
);

function setOpen(version: string, event: Event) {
  openReleases.value[version] = (event.currentTarget as HTMLDetailsElement).open;
}

function markRead() {
  if (LATEST_CHANGELOG_VERSION) settingsStore.markChangelogSeen(LATEST_CHANGELOG_VERSION);
}

const dateLabel = (date: string | null) =>
  date
    ? new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      }).format(new Date(`${date}T00:00:00`))
    : "Unreleased";
</script>

<template>
  <section id="changelog" class="scroll-mt-28 lg:scroll-mt-16">
    <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-base font-semibold tracking-tight">Changelog</h2>
          <span
            v-if="unread"
            class="rounded-full bg-foreground px-2 py-0.5 text-[10px] font-semibold tracking-wide text-background uppercase"
          >
            New
          </span>
        </div>
        <p class="mt-1 text-sm leading-6 text-muted-foreground">
          What changed in each release. Older entries stay here so you can catch up on anything you
          missed.
        </p>
      </div>

      <Button
        v-if="unread"
        variant="outline"
        size="sm"
        class="self-start sm:shrink-0"
        @click="markRead"
      >
        Mark all as read
      </Button>
    </div>

    <p
      v-if="!CHANGELOG_RELEASES.length"
      class="mt-4 rounded-xl border border-dashed border-input px-4 py-8 text-center text-sm text-muted-foreground"
    >
      No release notes yet.
    </p>

    <div v-else class="mt-4 flex flex-col gap-2">
      <details
        v-for="(release, index) in CHANGELOG_RELEASES"
        :key="release.version"
        class="group overflow-hidden rounded-xl border border-border bg-card shadow-xs"
        :open="openReleases[release.version]"
        @toggle="setOpen(release.version, $event)"
      >
        <summary
          class="flex cursor-pointer list-none items-center gap-3 px-4 py-3 outline-none transition-colors hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/20 [&::-webkit-details-marker]:hidden"
        >
          <span
            class="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-muted/50 text-muted-foreground"
            aria-hidden="true"
          >
            <ScrollText class="size-4" />
          </span>

          <span class="min-w-0 flex-1">
            <span class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-semibold">v{{ release.version }}</span>
              <span
                v-if="index === 0"
                class="rounded-full border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
              >
                Latest
              </span>
              <span
                v-if="unread && index === 0"
                class="rounded-full bg-foreground px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-background uppercase"
              >
                New
              </span>
            </span>
            <span class="mt-0.5 block text-[11px] text-muted-foreground">
              {{ dateLabel(release.date) }}
            </span>
          </span>

          <ChevronDown
            class="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
          />
        </summary>

        <div class="border-t border-border px-4 py-4">
          <div v-for="(section, sectionIndex) in release.sections" :key="section.title">
            <h3
              class="text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase"
              :class="sectionIndex > 0 && 'mt-5'"
            >
              {{ section.title }}
            </h3>

            <ul class="mt-2 flex flex-col gap-1.5">
              <li
                v-for="(item, itemIndex) in section.items"
                :key="itemIndex"
                class="flex gap-2 text-sm leading-6"
              >
                <span
                  class="mt-2.5 size-1 shrink-0 rounded-full bg-muted-foreground/40"
                  aria-hidden="true"
                />
                <span class="min-w-0">
                  <template
                    v-for="(segment, segmentIndex) in inlineSegments(item)"
                    :key="segmentIndex"
                  >
                    <code
                      v-if="segment.code"
                      class="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]"
                      >{{ segment.text }}</code
                    >
                    <strong v-else-if="segment.strong" class="font-semibold">{{
                      segment.text
                    }}</strong>
                    <template v-else>{{ segment.text }}</template>
                  </template>
                </span>
              </li>
            </ul>
          </div>
        </div>
      </details>
    </div>
  </section>
</template>
