/**
 * Wire protocol a provider speaks. This is the only axis that decides which
 * AI SDK factory builds the model, so adding a provider preset never means
 * touching the resolver.
 */
export type Protocol = "openai" | "anthropic" | "google" | "openai-compatible" | "opencode-server";

/** Normalised token counts from the provider's usage metadata. */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
}

export interface ProviderConfig {
  id: string;
  /** Preset id this was created from, or "custom". Drives the icon and docs link. */
  presetId: string;
  /** User-facing name, defaults to the preset label but is editable. */
  label: string;
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  /** Extra headers merged into every request (e.g. OpenRouter attribution). */
  headers: Record<string, string>;
  enabled: boolean;
  /**
   * Optional prices in USD per million tokens, used only to estimate spend.
   * Provider-level rather than per-model: most setups chat with one model per
   * provider, and this keeps the configuration small.
   */
  pricing?: {
    inputPerMillion: number;
    outputPerMillion: number;
  } | null;
  /** Model ids from the last successful discovery, used to seed the picker. */
  cachedModels: string[];
  cachedModelsAt: number | null;
  createdAt: number;
}

/** A provider + model pair. Chats store this so history survives config edits. */
export interface ModelRef {
  providerId: string;
  modelId: string;
}

export interface GenerationParams {
  temperature: number | null;
  maxOutputTokens: number | null;
  topP: number | null;
  systemPrompt: string;
}

export interface Attachment {
  id: string;
  name: string;
  /** MIME type; anything starting with image/ renders as a thumbnail. */
  mediaType: string;
  size: number;
  /**
   * Images are stored as blobs; text files keep their decoded contents; PDFs
   * keep both the original blob and the text extracted in the browser.
   */
  kind: "image" | "text" | "pdf";
  blob?: Blob;
  text?: string;
  /** PDF only: total pages in the original document. */
  pageCount?: number;
  /** PDF only: pages with little or no text layer, such as scans. */
  emptyPages?: number[];
  /** PDF only: inline the extraction, or send the original file part. */
  pdfMode?: "text" | "native";
  /** PDF only: extraction stopped at the configured page or character cap. */
  truncated?: boolean;
}

export type MessageRole = "user" | "assistant" | "system";

/** One candidate reply for an assistant turn. */
export interface MessageVariant {
  content: string;
  reasoning?: string;
  createdAt: number;
  model?: ModelRef;
  usage?: TokenUsage;
  finishReason?: string;
  error?: string;
}

export interface Message {
  id: string;
  chatId: string;
  role: MessageRole;
  content: string;
  /** Present on assistant messages from models that emit reasoning. */
  reasoning?: string;
  attachments: Attachment[];
  createdAt: number;
  /** Set when generation failed; the message is kept so the user can retry. */
  error?: string;
  /** Which model produced this, for the per-message footer. */
  model?: ModelRef;
  /** Tokens reported by the provider for this turn, when it reports them. */
  usage?: TokenUsage;
  /** Why the provider stopped: "stop", "length", "content-filter", etc. */
  finishReason?: string;
  /**
   * Alternate replies to the same prompt. The active one is mirrored into the
   * fields above, so everything that reads a message keeps working unchanged.
   */
  variants?: MessageVariant[];
  activeVariant?: number;
}

export interface Chat {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: ModelRef | null;
  /** Per-chat overrides; null fields fall back to global defaults. */
  params: Partial<GenerationParams>;
  /** Pinned chats group first in the sidebar, regardless of recency. */
  pinned?: boolean;
}

/** A reusable prompt, inserted into the composer rather than sent directly. */
export interface SavedPrompt {
  id: string;
  title: string;
  prompt: string;
}

/**
 * Optional knobs that are useful to power users but should not crowd the main
 * settings. Values are still validated at the point of use.
 */
export interface ExperimentalSettings {
  /** How often streamed Markdown is re-rendered; 0 redraws on every token. */
  markdownThrottleMs: number;
  /** Follow the tail of the conversation while a reply streams in. */
  autoScroll: boolean;
  /** Show the provider/model id and finish reason under assistant replies. */
  showDebugMetadata: boolean;
}

export interface AppSettings {
  theme: "light" | "dark" | "system";
  defaultModel: ModelRef | null;
  /** Retried once when the selected model fails before producing any text. */
  fallbackModel: ModelRef | null;
  defaults: GenerationParams;
  savedPrompts: SavedPrompt[];
  sendOnEnter: boolean;
  /** Number of prior messages sent as context; 0 means the whole chat. */
  contextLimit: number;
  /** The model's context window in tokens, used for the budget meter. 0 = unknown. */
  contextWindow: number;
  /** Show per-message token counts and cost estimates. */
  showUsage: boolean;
  /** Latest changelog version the user has opened. null means nothing read yet. */
  changelogSeenVersion: string | null;
  experimental: ExperimentalSettings;
}

export interface ExportBundle {
  version: 1;
  exportedAt: number;
  chats: Chat[];
  messages: Message[];
  /** Provider configs are exported without keys unless explicitly included. */
  providers: ProviderConfig[];
  settings: AppSettings;
}
