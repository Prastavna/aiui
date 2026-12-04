<script setup lang="ts">
import { ArrowUp, BookMarked, Mic, Paperclip, Settings2, Square, X } from "lucide-vue-next";
import { PopoverAnchor, PopoverContent, PopoverPortal, PopoverRoot } from "reka-ui";
import { computed, nextTick, onUnmounted, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import Button from "@/components/ui/Button.vue";
import { classifyAttachment, unsupportedAttachmentReason } from "@/lib/attachments";
import { readDraft, writeDraft } from "@/lib/drafts";
import {
  type DictationHandle,
  insertTranscript,
  isSpeechSupported,
  startDictation,
} from "@/lib/speech";
import { showToast } from "@/lib/toast";
import type { Attachment } from "@/lib/types";
import { formatBytes, uid } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";

const props = defineProps<{
  streaming: boolean;
  disabled: boolean;
  /** Shown in place of the prompt so a blocked composer explains itself. */
  disabledReason?: string | null;
  /** Chat the draft belongs to; null means the not-yet-created chat. */
  draftKey: string | null;
}>();
const emit = defineEmits<{
  send: [text: string, attachments: Attachment[]];
  stop: [];
}>();

const settingsStore = useSettingsStore();
const router = useRouter();

const savedPrompts = computed(() => settingsStore.settings.savedPrompts);
const promptsOpen = ref(false);

const text = ref("");
const attachments = ref<Attachment[]>([]);
const textarea = ref<HTMLTextAreaElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const dragging = ref(false);

/** Browser dictation state; the handle is null whenever nothing is listening. */
const dictation = shallowRef<DictationHandle | null>(null);
const listening = ref(false);
const interim = ref("");
const speechSupported = isSpeechSupported();

/** Text files above this are almost certainly not meant to be pasted inline. */
const MAX_TEXT_BYTES = 512 * 1024;

const canSend = computed(
  () =>
    !props.disabled &&
    !props.streaming &&
    (text.value.trim().length > 0 || attachments.value.length > 0),
);

/**
 * Thumbnail URLs, rebuilt in a watcher so the prior batch gets revoked.
 * A computed would leak a URL per recompute.
 */
const previews = ref<{ id: string; name: string; url: string | null }[]>([]);

function revokePreviews() {
  for (const preview of previews.value) {
    if (preview.url) URL.revokeObjectURL(preview.url);
  }
}

watch(
  attachments,
  (list) => {
    revokePreviews();
    previews.value = list.map((attachment) => ({
      id: attachment.id,
      name: attachment.name,
      url:
        attachment.kind === "image" && attachment.blob
          ? URL.createObjectURL(attachment.blob)
          : null,
    }));
  },
  { deep: true, immediate: true },
);

onUnmounted(revokePreviews);

// A hidden tab or a disabled composer should never keep the microphone open.
watch(
  () => props.disabled || props.streaming,
  (blocked) => {
    if (blocked) dictation.value?.abort();
  },
);
onUnmounted(() => dictation.value?.abort());

// Grow the textarea with its content, capped so the message list keeps room.
watch(text, async () => {
  await nextTick();
  const element = textarea.value;
  if (!element) return;
  element.style.height = "auto";
  element.style.height = `${Math.min(element.scrollHeight, 240)}px`;
});

/**
 * Drafts are written on a short delay, then flushed synchronously when the
 * chat changes. The sync flush matters: loading the next chat's draft must not
 * be what gets saved under the previous chat's key.
 */
let draftTimer: ReturnType<typeof setTimeout> | null = null;
let loadingDraft = false;

function cancelDraftTimer() {
  if (!draftTimer) return;
  clearTimeout(draftTimer);
  draftTimer = null;
}

function flushDraft(key: string | null = props.draftKey) {
  cancelDraftTimer();
  if (loadingDraft) return;
  writeDraft(key, text.value);
}

watch(text, (value) => {
  if (loadingDraft) return;
  cancelDraftTimer();
  draftTimer = setTimeout(() => {
    draftTimer = null;
    writeDraft(props.draftKey, value);
  }, 250);
});

watch(
  () => props.draftKey,
  (next, previous) => {
    // `previous` is written before the next key is read, so the two never mix.
    cancelDraftTimer();
    if (previous !== undefined) writeDraft(previous, text.value);

    loadingDraft = true;
    text.value = readDraft(next);
    void nextTick(() => {
      loadingDraft = false;
    });
  },
  { immediate: true, flush: "sync" },
);

onUnmounted(() => flushDraft());

async function addFiles(files: FileList | File[]) {
  for (const file of Array.from(files)) {
    const kind = classifyAttachment(file);

    if (kind === "unsupported") {
      showToast(unsupportedAttachmentReason(file));
      continue;
    }

    if (kind === "image") {
      attachments.value.push({
        id: uid(),
        name: file.name || "pasted-image.png",
        mediaType: file.type,
        size: file.size,
        kind: "image",
        blob: file,
      });
      continue;
    }

    // Reading a huge file into memory and inlining it would blow the context
    // window long before it reached the model.
    if (file.size > MAX_TEXT_BYTES) {
      showToast(
        `${file.name} is ${formatBytes(file.size)}. Text attachments are capped at ${formatBytes(
          MAX_TEXT_BYTES,
        )}.`,
      );
      continue;
    }

    attachments.value.push({
      id: uid(),
      name: file.name,
      mediaType: file.type || "text/plain",
      size: file.size,
      kind: "text",
      text: await file.text(),
    });
  }
}

function onPaste(event: ClipboardEvent) {
  const files = Array.from(event.clipboardData?.files ?? []);
  if (!files.length) return;
  // Only intercept when there are real files; plain text pastes normally.
  event.preventDefault();
  void addFiles(files);
}

function onDrop(event: DragEvent) {
  dragging.value = false;
  const files = event.dataTransfer?.files;
  if (files?.length) void addFiles(files);
}

function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files?.length) void addFiles(input.files);
  input.value = "";
}

function removeAttachment(id: string) {
  attachments.value = attachments.value.filter((attachment) => attachment.id !== id);
}

/** Drops text in at the caret, spaced away from surrounding text. */
function insertAtCaret(value: string) {
  const element = textarea.value;
  const start = element ? element.selectionStart : text.value.length;
  const end = element ? element.selectionEnd : text.value.length;
  const result = insertTranscript(text.value, value, start, end);
  if (result.value === text.value) return;

  const hadFocus = element !== null && document.activeElement === element;
  text.value = result.value;
  // Restore the caret without focusing: on touch devices, focusing would pop
  // the keyboard up while the user is still dictating.
  void nextTick(() => {
    if (!element) return;
    if (hadFocus) element.focus();
    element.setSelectionRange(result.caret, result.caret);
  });
}

function insertSpeech(transcript: string) {
  insertAtCaret(transcript);
}

function insertPrompt(prompt: string) {
  promptsOpen.value = false;
  insertAtCaret(prompt);
}

async function managePrompts() {
  promptsOpen.value = false;
  await router.push("/settings");
}

function toggleDictation() {
  if (dictation.value) {
    dictation.value.stop();
    return;
  }
  if (props.disabled) return;

  const handle = startDictation({
    onStart: () => {
      listening.value = true;
    },
    onInterim: (value) => {
      interim.value = value;
    },
    onFinal: insertSpeech,
    onError: (message) => showToast(message),
    onEnd: () => {
      dictation.value = null;
      listening.value = false;
      interim.value = "";
    },
  });

  if (!handle) {
    showToast("Voice input isn't supported in this browser.");
    return;
  }
  dictation.value = handle;
  // Respond to the tap immediately; the browser may still be asking for mic
  // permission before onstart fires.
  listening.value = true;
}

function submit() {
  if (!canSend.value) return;
  // Words still being recognised belong to the draft that's now leaving.
  dictation.value?.abort();
  emit("send", text.value, attachments.value);
  text.value = "";
  attachments.value = [];
  cancelDraftTimer();
  writeDraft(props.draftKey, "");
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== "Enter") return;

  const sendOnEnter = settingsStore.settings.sendOnEnter;
  const wantsSend = sendOnEnter ? !event.shiftKey : event.metaKey || event.ctrlKey;

  if (wantsSend) {
    event.preventDefault();
    submit();
  }
}

/** Puts the caret at the end, ready to type. */
async function focus() {
  await nextTick();
  const element = textarea.value;
  if (!element) return;
  element.focus();
  element.setSelectionRange(element.value.length, element.value.length);
}

/** Used by the empty-state starter cards to drop a prompt in and focus it. */
async function fill(prompt: string) {
  text.value = prompt;
  await focus();
}

defineExpose({ fill, focus });
</script>

<template>
  <div class="border-t border-border bg-background px-3 pt-3 pb-safe sm:px-4">
    <div class="mx-auto max-w-3xl">
      <div
        class="rounded-2xl border border-input bg-card shadow-sm transition-[border-color,box-shadow] duration-150 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/15"
        :class="dragging && 'border-ring ring-[3px] ring-ring/20'"
        @dragover.prevent="dragging = true"
        @dragleave="dragging = false"
        @drop.prevent="onDrop"
      >
        <div v-if="previews.length" class="flex flex-wrap gap-2 p-2.5 pb-0">
          <div v-for="attachment in previews" :key="attachment.id" class="relative">
            <img
              v-if="attachment.url"
              :src="attachment.url"
              :alt="attachment.name"
              class="size-16 rounded-lg border border-border object-cover"
            />
            <span
              v-else
              class="flex h-16 max-w-40 items-center rounded-lg border border-border bg-muted px-2 font-mono text-xs break-all text-muted-foreground"
            >
              {{ attachment.name }}
            </span>
            <button
              type="button"
              class="absolute -top-1.5 -right-1.5 flex size-6 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:text-foreground"
              aria-label="Remove attachment"
              @click="removeAttachment(attachment.id)"
            >
              <X class="size-3" />
            </button>
          </div>
        </div>

        <div class="flex items-end gap-1 p-1.5">
          <Button
            variant="ghost"
            size="icon-sm"
            class="size-10 rounded-lg text-muted-foreground hover:text-foreground disabled:opacity-40"
            :disabled="disabled"
            title="Attach files"
            aria-label="Attach files"
            @click="fileInput?.click()"
          >
            <Paperclip class="size-4" />
          </Button>
          <input ref="fileInput" type="file" multiple class="hidden" @change="onFilePicked" />

          <Button
            v-if="speechSupported"
            variant="ghost"
            size="icon-sm"
            class="size-10 rounded-lg text-muted-foreground hover:text-foreground disabled:opacity-40"
            :class="
              listening
                ? 'bg-destructive/10 text-destructive ring-1 ring-destructive/30 hover:bg-destructive/15 hover:text-destructive'
                : undefined
            "
            :disabled="disabled"
            :aria-pressed="listening"
            :title="listening ? 'Stop voice input' : 'Start voice input'"
            :aria-label="listening ? 'Stop voice input' : 'Start voice input'"
            @click="toggleDictation"
          >
            <Mic class="size-4" />
          </Button>

          <PopoverRoot v-if="savedPrompts.length" v-model:open="promptsOpen">
            <PopoverAnchor as-child>
              <Button
                variant="ghost"
                size="icon-sm"
                class="size-10 rounded-lg text-muted-foreground hover:text-foreground"
                title="Insert a saved prompt"
                aria-label="Insert a saved prompt"
              >
                <BookMarked class="size-4" />
              </Button>
            </PopoverAnchor>
            <PopoverPortal>
              <PopoverContent
                side="top"
                align="start"
                :side-offset="8"
                class="z-50 w-72 overflow-hidden rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none"
              >
                <p
                  class="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase"
                >
                  Saved prompts
                </p>
                <button
                  v-for="prompt in savedPrompts"
                  :key="prompt.id"
                  type="button"
                  class="flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent"
                  @click="insertPrompt(prompt.prompt)"
                >
                  <span class="text-sm font-medium">{{ prompt.title }}</span>
                  <span class="line-clamp-2 text-xs whitespace-pre-wrap text-muted-foreground">
                    {{ prompt.prompt }}
                  </span>
                </button>
                <div class="mt-1 border-t border-border pt-1">
                  <button
                    type="button"
                    class="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    @click="managePrompts"
                  >
                    <Settings2 class="size-3.5" />
                    Manage prompts
                  </button>
                </div>
              </PopoverContent>
            </PopoverPortal>
          </PopoverRoot>

          <textarea
            ref="textarea"
            v-model="text"
            rows="1"
            dir="auto"
            :enterkeyhint="settingsStore.settings.sendOnEnter ? 'send' : 'enter'"
            :placeholder="
              disabled
                ? (disabledReason ?? 'Add a provider in Settings to start')
                : 'Send a message…'
            "
            :disabled="disabled"
            aria-label="Message"
            class="scrollbar-thin max-h-60 min-h-10 flex-1 resize-none bg-transparent px-1 py-2 text-[0.9375rem] leading-6 outline-none placeholder:text-muted-foreground disabled:opacity-60"
            @keydown="onKeydown"
            @paste="onPaste"
          />

          <Button
            v-if="streaming"
            size="icon-sm"
            variant="secondary"
            class="size-10 rounded-lg"
            title="Stop generating"
            aria-label="Stop generating"
            @click="emit('stop')"
          >
            <Square class="size-3.5 fill-current" />
          </Button>
          <Button
            v-else
            size="icon-sm"
            class="size-10 rounded-lg"
            :disabled="!canSend"
            title="Send message"
            aria-label="Send message"
            @click="submit"
          >
            <ArrowUp class="size-4" />
          </Button>
        </div>

        <div
          v-if="listening"
          class="flex items-center gap-2 border-t border-border/60 px-3 py-2 text-xs text-muted-foreground"
        >
          <span
            class="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive"
            aria-hidden="true"
          />
          <span class="line-clamp-2 min-w-0" aria-hidden="true">{{ interim || "Listening…" }}</span>
          <span class="sr-only" role="status" aria-live="polite">Listening for voice input</span>
        </div>
      </div>

      <p class="mt-2 hidden text-center text-[11px] text-muted-foreground sm:block">
        {{
          settingsStore.settings.sendOnEnter
            ? "Enter to send · Shift+Enter for a new line"
            : "Ctrl+Enter to send"
        }}
        · ⌘K commands
      </p>
    </div>
  </div>
</template>
