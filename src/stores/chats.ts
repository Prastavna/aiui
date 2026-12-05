import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { buildModelMessages, deriveTitle, streamAssistant } from "@/lib/chat-engine";
import * as db from "@/lib/db";
import { clearDrafts, deleteDraft } from "@/lib/drafts";
import { nativePdfLimits } from "@/lib/providers/capabilities";
import { sessionHeaders } from "@/lib/providers/presets";
import { explainNetworkError, isRetryableError } from "@/lib/providers/resolve";
import { showToast } from "@/lib/toast";
import type {
  Attachment,
  Chat,
  GenerationParams,
  Message,
  MessageVariant,
  ModelRef,
} from "@/lib/types";
import { combineUsage } from "@/lib/usage";
import { uid } from "@/lib/utils";
import { useProvidersStore } from "./providers";
import { useSettingsStore } from "./settings";

export const useChatsStore = defineStore("chats", () => {
  const providersStore = useProvidersStore();
  const settingsStore = useSettingsStore();

  const chats = ref<Chat[]>([]);
  const activeId = ref<string | null>(null);
  const messages = ref<Message[]>([]);
  const loading = ref(false);
  const streaming = ref(false);
  /** Id of the assistant message currently being written into. */
  const streamingMessageId = ref<string | null>(null);

  let abortController: AbortController | null = null;

  const activeChat = computed(() => chats.value.find((chat) => chat.id === activeId.value) ?? null);

  /** Per-chat overrides layered onto the global defaults. */
  const effectiveParams = computed<GenerationParams>(() => {
    const defaults = settingsStore.settings.defaults;
    const overrides = activeChat.value?.params ?? {};
    return {
      temperature: overrides.temperature ?? defaults.temperature,
      maxOutputTokens: overrides.maxOutputTokens ?? defaults.maxOutputTokens,
      topP: overrides.topP ?? defaults.topP,
      systemPrompt: overrides.systemPrompt ?? defaults.systemPrompt,
    };
  });

  async function loadChats() {
    chats.value = await db.listChats();
  }

  async function openChat(id: string) {
    if (activeId.value === id && messages.value.length) return;
    loading.value = true;
    activeId.value = id;
    try {
      messages.value = await db.listMessages(id);
    } finally {
      loading.value = false;
    }
  }

  async function createChat(model?: ModelRef | null): Promise<Chat> {
    const now = Date.now();
    const chat: Chat = {
      id: uid(),
      title: "New chat",
      createdAt: now,
      updatedAt: now,
      model: model ?? settingsStore.settings.defaultModel,
      params: {},
    };
    await db.putChat(chat);
    chats.value = [chat, ...chats.value];
    activeId.value = chat.id;
    messages.value = [];
    return chat;
  }

  async function persistChat(chat: Chat) {
    await db.putChat(chat);
    const index = chats.value.findIndex((c) => c.id === chat.id);
    if (index !== -1) chats.value[index] = chat;
  }

  async function renameChat(id: string, title: string) {
    const chat = chats.value.find((c) => c.id === id);
    if (!chat) return;
    await persistChat({ ...chat, title: title.trim() || "Untitled" });
  }

  /** Pinning is organisational, so it deliberately leaves updatedAt alone. */
  async function togglePin(id: string) {
    const chat = chats.value.find((candidate) => candidate.id === id);
    if (!chat) return;
    await persistChat({ ...chat, pinned: !chat.pinned });
  }

  async function setChatModel(id: string, model: ModelRef) {
    const chat = chats.value.find((c) => c.id === id);
    if (!chat) return;
    await persistChat({ ...chat, model });
  }

  async function setChatParams(id: string, params: Partial<GenerationParams>) {
    const chat = chats.value.find((c) => c.id === id);
    if (!chat) return;
    await persistChat({ ...chat, params });
  }

  /**
   * Returns the removed chat and its messages so the sidebar can offer an
   * undo after the fact instead of a modal confirmation before it.
   */
  async function deleteChat(id: string): Promise<{ chat: Chat; messages: Message[] } | null> {
    const chat = chats.value.find((candidate) => candidate.id === id);
    if (!chat) return null;

    const removedMessages = await db.listMessages(id);
    await db.deleteChat(id);
    deleteDraft(id);
    chats.value = chats.value.filter((candidate) => candidate.id !== id);
    if (activeId.value === id) {
      activeId.value = null;
      messages.value = [];
    }
    return { chat, messages: removedMessages };
  }

  /** Puts a deleted chat back, including its transcript. */
  async function restoreChat(chat: Chat, restoredMessages: Message[]) {
    await db.importData([chat], restoredMessages);
    chats.value = [chat, ...chats.value.filter((candidate) => candidate.id !== chat.id)].sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );
  }

  async function deleteAll() {
    stop();
    await db.deleteAllChats();
    clearDrafts();
    chats.value = [];
    messages.value = [];
    activeId.value = null;
  }

  function stop() {
    abortController?.abort();
    abortController = null;
    streaming.value = false;
    streamingMessageId.value = null;
  }

  function snapshotVariant(message: Message): MessageVariant {
    return {
      content: message.content,
      reasoning: message.reasoning,
      createdAt: message.createdAt,
      model: message.model,
      usage: message.usage,
      finishReason: message.finishReason,
      error: message.error,
    };
  }

  /** Turns the message itself into variant 0 the first time it is regenerated. */
  function ensureVariants(message: Message): MessageVariant[] {
    if (!message.variants?.length) {
      message.variants = [snapshotVariant(message)];
      message.activeVariant = 0;
    }
    if (
      message.activeVariant === undefined ||
      message.activeVariant < 0 ||
      message.activeVariant >= message.variants.length
    ) {
      message.activeVariant = message.variants.length - 1;
    }
    return message.variants;
  }

  /** Mirrors a stored variant back onto the message's public fields. */
  function applyVariant(message: Message, index: number) {
    const variant = message.variants?.[index];
    if (!variant) return;
    message.activeVariant = index;
    message.content = variant.content;
    message.reasoning = variant.reasoning;
    message.model = variant.model;
    message.usage = variant.usage;
    message.finishReason = variant.finishReason;
    message.error = variant.error;
  }

  /** Writes the streamed fields back into the active variant before persisting. */
  function syncActiveVariant(message: Message) {
    const variants = message.variants;
    if (!variants || message.activeVariant === undefined) return;
    const variant = variants[message.activeVariant];
    if (!variant) return;
    variant.content = message.content;
    variant.reasoning = message.reasoning;
    variant.model = message.model;
    variant.usage = message.usage;
    variant.finishReason = message.finishReason;
    variant.error = message.error;
  }

  /**
   * Runs one assistant turn against the chat's current message list.
   * Shared by send() and regenerate() so both behave identically.
   *
   * When `existing` is supplied, the turn streams into that message instead of
   * appending a new one. Regenerate uses this to add a variant in place.
   */
  async function runTurn(
    input: Chat,
    existing?: Message,
    fallbackVariant?: number,
    allowFallback = true,
  ) {
    // A chat created before any model existed keeps model: null, while the
    // header picker displays the global default in its place. Honour the same
    // fallback here, so the model the user can see selected is the one that
    // runs, and pin it to the chat so later turns don't depend on the default.
    const modelRef = existing?.model ?? input.model ?? settingsStore.settings.defaultModel;
    const chat = modelRef && !input.model ? { ...input, model: modelRef } : input;
    if (chat !== input) await persistChat(chat);

    let assistant: Message;
    if (existing) {
      assistant = existing;
    } else {
      assistant = {
        id: uid(),
        chatId: chat.id,
        role: "assistant",
        content: "",
        reasoning: "",
        attachments: [],
        createdAt: Date.now(),
        model: modelRef ?? undefined,
      };
      messages.value = [...messages.value, assistant];
    }

    streamingMessageId.value = assistant.id;
    streaming.value = true;

    abortController = new AbortController();
    // Resolve through the store so updates go through the array's reactive
    // proxy. A freshly created assistant is still a raw object here, and
    // mutating that would only show up the next time something else re-renders.
    const live = messages.value.find((message) => message.id === assistant.id) ?? assistant;
    // A fallback retry runs its own turn and persists the chat; the outer
    // finally must not write the pre-fallback chat back over it.
    let handedOff = false;

    try {
      // Raised in here rather than before the message exists: a rejection out
      // of runTurn escapes send(), whose callers don't catch, so the turn used
      // to fail with nothing on screen and no request in the network log.
      if (!modelRef) {
        throw new Error("Pick a model before sending a message.");
      }

      const model = providersStore.resolve(modelRef);
      const provider = providersStore.byId(modelRef.providerId);
      const pdfLimits = provider ? nativePdfLimits(provider.protocol) : null;
      const modelMessages = await buildModelMessages(
        messages.value.slice(0, -1),
        effectiveParams.value.systemPrompt,
        settingsStore.settings.contextLimit,
        {
          nativePdf: pdfLimits !== null,
          nativePdfMaxBytes: pdfLimits?.maxBytes,
          nativePdfMaxPages: pdfLimits?.maxPages,
        },
      );

      const { text, reasoning, usage, finishReason } = await streamAssistant({
        model,
        messages: modelMessages,
        params: effectiveParams.value,
        signal: abortController.signal,
        headers: provider ? sessionHeaders(provider.presetId, chat.id) : undefined,
        handlers: {
          onText: (delta) => {
            live.content += delta;
          },
          onReasoning: (delta) => {
            live.reasoning = (live.reasoning ?? "") + delta;
          },
        },
      });

      live.content = text;
      live.reasoning = reasoning || undefined;
      live.usage = usage;
      live.finishReason = finishReason;
      syncActiveVariant(live);
      await db.putMessage({ ...live });
    } catch (error) {
      const aborted =
        error instanceof Error && (error.name === "AbortError" || /aborted/i.test(error.message));

      if (aborted) {
        // Keep whatever streamed in before the user hit stop.
        if (live.content.trim()) {
          syncActiveVariant(live);
          await db.putMessage({ ...live });
        } else if (existing) {
          // A stopped attempt that produced nothing should not leave an empty
          // variant behind; fall back to the reply the user was looking at.
          if (live.variants && live.variants.length > 1) {
            live.variants.pop();
            applyVariant(live, fallbackVariant ?? live.variants.length - 1);
          }
          await db.putMessage({ ...live });
        } else {
          messages.value = messages.value.filter((m) => m.id !== live.id);
        }
      } else {
        const fallback = settingsStore.settings.fallbackModel;
        const sameModel =
          !fallback ||
          !modelRef ||
          (fallback.providerId === modelRef.providerId && fallback.modelId === modelRef.modelId);
        const canFallback =
          allowFallback &&
          fallback !== null &&
          !sameModel &&
          !live.content.trim() &&
          Boolean(providersStore.byId(fallback.providerId)) &&
          isRetryableError(error);

        if (canFallback && fallback) {
          handedOff = true;
          showToast(`Retrying with ${providersStore.labelFor(fallback)}`);
          if (existing) {
            // Keep the same message/variant, just change which model fills it.
            live.model = fallback;
            live.error = undefined;
            syncActiveVariant(live);
            await runTurn({ ...chat, model: fallback }, existing, fallbackVariant, false);
          } else {
            // The first attempt produced nothing, so replace the shell rather
            // than leaving an empty assistant bubble above the retry.
            messages.value = messages.value.filter((m) => m.id !== live.id);
            await runTurn({ ...chat, model: fallback }, undefined, undefined, false);
          }
          return;
        }

        const provider = modelRef ? providersStore.byId(modelRef.providerId) : undefined;
        live.error = explainNetworkError(error, provider?.baseUrl ?? "");
        syncActiveVariant(live);
        await db.putMessage({ ...live });
      }
    } finally {
      streaming.value = false;
      streamingMessageId.value = null;
      abortController = null;
      if (!handedOff) {
        await persistChat({ ...chat, updatedAt: Date.now() });
        chats.value = [...chats.value].sort((a, b) => b.updatedAt - a.updatedAt);
      }
    }
  }

  async function send(text: string, attachments: Attachment[] = []) {
    const trimmed = text.trim();
    if ((!trimmed && !attachments.length) || streaming.value) return;

    let chat = activeChat.value;
    chat ??= await createChat();

    const user: Message = {
      id: uid(),
      chatId: chat.id,
      role: "user",
      content: trimmed,
      attachments,
      createdAt: Date.now(),
    };
    messages.value = [...messages.value, user];

    // Report a failed save on the message instead of rejecting: an exception
    // here escapes to ChatView's uncaught handler, which would abandon the turn
    // with nothing on screen. The turn still runs — an unsaved history is worth
    // less than a dead composer.
    try {
      await db.putMessage(user);
    } catch (error) {
      const live = messages.value[messages.value.length - 1];
      live.error = `Couldn't save this message: ${
        error instanceof Error ? error.message : String(error)
      }`;
    }

    // Name the chat from its opening message rather than leaving "New chat".
    // A PDF-only turn names the chat after the file.
    const titleSource =
      trimmed || attachments[0]?.name.replace(/\.[^.]+$/, "").trim() || attachments[0]?.name || "";
    if (chat.title === "New chat" && titleSource) {
      chat = { ...chat, title: deriveTitle(titleSource) };
      await persistChat(chat);
    }

    await runTurn(chat);
  }

  /**
   * Adds a fresh variant to an assistant message instead of destroying the old
   * answer. Replies after it are dropped: they were answers to a variant the
   * user is no longer looking at.
   */
  async function regenerate(messageId: string) {
    const chat = activeChat.value;
    if (!chat || streaming.value) return;

    const index = messages.value.findIndex((m) => m.id === messageId);
    if (index === -1) return;

    const target = messages.value[index];
    if (target.role !== "assistant") return;

    const variants = ensureVariants(target);
    const fallbackVariant = target.activeVariant ?? variants.length - 1;

    const next = messages.value[index + 1];
    if (next) {
      await db.deleteMessagesFrom(chat.id, next.createdAt);
      messages.value = messages.value.slice(0, index + 1);
    }

    const modelRef = target.model ?? chat.model ?? settingsStore.settings.defaultModel;
    target.variants = [
      ...variants,
      {
        content: "",
        reasoning: "",
        createdAt: Date.now(),
        model: modelRef ?? undefined,
      },
    ];
    target.activeVariant = target.variants.length - 1;
    target.content = "";
    target.reasoning = "";
    target.usage = undefined;
    target.finishReason = undefined;
    target.error = undefined;
    target.model = modelRef ?? undefined;

    await runTurn(chat, target, fallbackVariant);
  }

  /**
   * Shows another candidate reply for the same prompt. Later messages are
   * removed because they were generated from a different answer; the toast
   * makes that recoverable.
   */
  async function selectVariant(messageId: string, variantIndex: number) {
    const chat = activeChat.value;
    if (!chat || streaming.value) return;

    const index = messages.value.findIndex((message) => message.id === messageId);
    if (index === -1) return;

    const message = messages.value[index];
    if (!message.variants || variantIndex < 0 || variantIndex >= message.variants.length) return;

    const previous = message.activeVariant ?? 0;
    if (previous === variantIndex) return;

    const removed = messages.value.slice(index + 1);
    if (removed.length) {
      await db.deleteMessagesFrom(chat.id, removed[0].createdAt);
      messages.value = messages.value.slice(0, index + 1);
    }

    applyVariant(message, variantIndex);
    await db.putMessage({ ...message });

    if (removed.length) {
      showToast("Switched reply; later messages were removed", {
        label: "Undo",
        run: async () => {
          applyVariant(message, previous);
          await db.putMessage({ ...message });
          await db.importData([], removed);
          if (activeId.value !== chat.id) return;
          const at = messages.value.findIndex((candidate) => candidate.id === message.id);
          if (at === -1) return;
          messages.value = [...messages.value.slice(0, at + 1), ...removed].sort(
            (a, b) => a.createdAt - b.createdAt,
          );
        },
      });
    }
  }

  /**
   * Asks the model to keep writing into the same assistant message.
   *
   * The transcript already ends with the assistant's partial text, so a hidden
   * user instruction is all that's needed to make it a new turn. Only the last
   * message can continue: appending to an earlier one would leave the replies
   * after it describing a different answer.
   */
  async function continueMessage(messageId: string) {
    const chat = activeChat.value;
    if (!chat || streaming.value) return;

    const index = messages.value.findIndex((message) => message.id === messageId);
    if (index === -1 || index !== messages.value.length - 1) return;

    const target = messages.value[index];
    if (target.role !== "assistant" || !target.content.trim()) return;

    const modelRef = target.model ?? chat.model ?? settingsStore.settings.defaultModel;
    if (!modelRef) {
      target.error = "Pick a model before continuing.";
      return;
    }

    const provider = providersStore.byId(modelRef.providerId);
    streamingMessageId.value = target.id;
    streaming.value = true;
    abortController = new AbortController();

    try {
      const history = await buildModelMessages(
        messages.value.slice(0, index + 1),
        effectiveParams.value.systemPrompt,
        settingsStore.settings.contextLimit,
      );
      history.push({
        role: "user",
        content: "Continue exactly where you left off. Do not repeat any text you already wrote.",
      });

      const { usage, finishReason } = await streamAssistant({
        model: providersStore.resolve(modelRef),
        messages: history,
        params: effectiveParams.value,
        signal: abortController.signal,
        headers: provider ? sessionHeaders(provider.presetId, chat.id) : undefined,
        handlers: {
          onText: (delta) => {
            target.content += delta;
          },
          onReasoning: (delta) => {
            target.reasoning = (target.reasoning ?? "") + delta;
          },
        },
      });

      target.usage = combineUsage(target.usage, usage);
      target.finishReason = finishReason;
      target.error = undefined;
      syncActiveVariant(target);
      await db.putMessage({ ...target });
    } catch (error) {
      const aborted =
        error instanceof Error && (error.name === "AbortError" || /aborted/i.test(error.message));

      if (aborted) {
        if (target.content.trim()) {
          syncActiveVariant(target);
          await db.putMessage({ ...target });
        }
      } else {
        target.error = explainNetworkError(error, provider?.baseUrl ?? "");
        syncActiveVariant(target);
        await db.putMessage({ ...target });
      }
    } finally {
      streaming.value = false;
      streamingMessageId.value = null;
      abortController = null;
      await persistChat({ ...chat, updatedAt: Date.now() });
      chats.value = [...chats.value].sort((a, b) => b.updatedAt - a.updatedAt);
    }
  }

  async function deleteMessage(messageId: string): Promise<Message | null> {
    const message = messages.value.find((candidate) => candidate.id === messageId);
    if (!message) return null;

    await db.deleteMessage(messageId);
    messages.value = messages.value.filter((m) => m.id !== messageId);
    return message;
  }

  async function restoreMessage(message: Message) {
    await db.putMessage(message);
    // The toast outlives navigation. Only splice the transcript that is on
    // screen; otherwise the message would appear inside a different chat.
    if (activeId.value !== message.chatId) return;
    messages.value = [...messages.value, message].sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Rewrites a user message and re-runs everything downstream of it. */
  async function editAndResend(messageId: string, content: string) {
    const chat = activeChat.value;
    if (!chat || streaming.value) return;

    const index = messages.value.findIndex((m) => m.id === messageId);
    if (index === -1) return;

    const target = { ...messages.value[index], content: content.trim() };
    const following = messages.value[index + 1];
    if (following) {
      await db.deleteMessagesFrom(chat.id, following.createdAt);
    }

    messages.value = [...messages.value.slice(0, index), target];
    await db.putMessage(target);
    await runTurn(chat);
  }

  return {
    chats,
    activeId,
    activeChat,
    messages,
    loading,
    streaming,
    streamingMessageId,
    effectiveParams,
    loadChats,
    openChat,
    createChat,
    renameChat,
    togglePin,
    setChatModel,
    setChatParams,
    deleteChat,
    restoreChat,
    deleteAll,
    send,
    stop,
    regenerate,
    selectVariant,
    continueMessage,
    deleteMessage,
    restoreMessage,
    editAndResend,
  };
});
