import { type LanguageModel, type ModelMessage, streamText } from "ai";
import type { Attachment, GenerationParams, Message, TokenUsage } from "./types";
import { normaliseUsage } from "./usage";

/** Chunks handed back to the store as the response streams in. */
export interface StreamHandlers {
  onText: (delta: string) => void;
  onReasoning: (delta: string) => void;
}

export interface BuildMessageOptions {
  /** The selected provider accepts a PDF as a file part. */
  nativePdf?: boolean;
  /** Preflight limits for native PDFs; over-limit files fall back to text. */
  nativePdfMaxBytes?: number;
  nativePdfMaxPages?: number;
}

async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function fileFence(name: string, text: string, attributes = ""): string {
  return `<file name="${escapeAttribute(name)}"${attributes}>\n${text}\n</file>`;
}

function pdfFence(attachment: Attachment): string {
  const pages = attachment.pageCount ? ` pages="${attachment.pageCount}"` : "";
  return fileFence(attachment.name, attachment.text ?? "", ` type="pdf"${pages}`);
}

/** A fully textless PDF is better explained than sent as empty page markers. */
function inlinePdfBody(attachment: Attachment): string {
  const content = (attachment.text ?? "").replace(/--- page \d+ ---/g, "").trim();
  if (!content) {
    return `[No text could be extracted from ${attachment.name}. It may be a scanned PDF.]`;
  }
  return pdfFence(attachment);
}

/**
 * Converts stored messages into the AI SDK's wire format.
 *
 * Image attachments become image parts (vision models read them directly);
 * text and PDF text attachments are inlined into the prompt with a filename
 * fence, which works on every model rather than only those accepting file
 * parts. A PDF explicitly marked native becomes a file part when the selected
 * provider supports one.
 */
export async function buildModelMessages(
  messages: Message[],
  systemPrompt: string,
  contextLimit: number,
  options: BuildMessageOptions = {},
): Promise<ModelMessage[]> {
  const usable = messages.filter((m) => {
    if (m.error) return false;
    return (
      m.content.trim().length > 0 ||
      m.attachments.some(
        (a) =>
          (a.kind === "image" && Boolean(a.blob)) ||
          a.kind === "pdf" ||
          (a.kind === "text" && Boolean(a.text)),
      )
    );
  });
  const windowed = contextLimit > 0 ? usable.slice(-contextLimit) : usable;

  const result: ModelMessage[] = [];
  if (systemPrompt.trim()) {
    result.push({ role: "system", content: systemPrompt.trim() });
  }

  for (const message of windowed) {
    if (message.role === "system") continue;

    if (message.role === "assistant") {
      result.push({ role: "assistant", content: message.content });
      continue;
    }

    const images = message.attachments.filter((a) => a.kind === "image" && a.blob);
    const texts = message.attachments.filter((a) => a.kind === "text" && a.text);
    const pdfs = message.attachments.filter((a) => a.kind === "pdf");
    const nativePdfs =
      options.nativePdf === true
        ? pdfs.filter(
            (a) =>
              a.pdfMode === "native" &&
              a.blob &&
              (options.nativePdfMaxBytes === undefined || a.size <= options.nativePdfMaxBytes) &&
              (options.nativePdfMaxPages === undefined ||
                (a.pageCount ?? 0) <= options.nativePdfMaxPages),
          )
        : [];
    const inlinePdfs = pdfs.filter((a) => !nativePdfs.includes(a));

    const body = [
      ...texts.map((a) => fileFence(a.name, a.text ?? "")),
      ...inlinePdfs.map(inlinePdfBody),
      message.content,
    ]
      .filter((part) => part.trim().length > 0)
      .join("\n\n");

    const fileParts = await Promise.all(
      nativePdfs.map(async (a) => ({
        type: "file" as const,
        data: await blobToBytes(a.blob as Blob),
        mediaType: "application/pdf",
        filename: a.name,
      })),
    );

    if (!images.length && !fileParts.length) {
      result.push({ role: "user", content: body });
      continue;
    }

    result.push({
      role: "user",
      content: [
        ...fileParts,
        ...(await Promise.all(
          images.map(async (a) => ({
            type: "image" as const,
            image: await blobToBytes(a.blob as Blob),
            mediaType: a.mediaType,
          })),
        )),
        ...(body.trim() ? [{ type: "text" as const, text: body }] : []),
      ],
    });
  }

  return result;
}

/**
 * Streams one assistant turn. Resolves with the final text and reasoning;
 * throws on failure so the caller can persist the error onto the message.
 */
export async function streamAssistant(options: {
  model: LanguageModel;
  messages: ModelMessage[];
  params: GenerationParams;
  signal: AbortSignal;
  handlers: StreamHandlers;
  /** Per-request headers, such as a provider's session id. */
  headers?: Record<string, string>;
}): Promise<{
  text: string;
  reasoning: string;
  usage?: TokenUsage;
  finishReason?: string;
}> {
  const { model, messages, params, signal, handlers, headers } = options;

  const result = streamText({
    model,
    messages,
    abortSignal: signal,
    ...(headers && Object.keys(headers).length > 0 && { headers }),
    ...(params.temperature !== null && { temperature: params.temperature }),
    ...(params.topP !== null && { topP: params.topP }),
    ...(params.maxOutputTokens !== null && {
      maxOutputTokens: params.maxOutputTokens,
    }),
  });

  let text = "";
  let reasoning = "";
  let usage: TokenUsage | undefined;
  let finishReason: string | undefined;

  for await (const part of result.fullStream) {
    switch (part.type) {
      case "text-delta":
        text += part.text;
        handlers.onText(part.text);
        break;
      case "reasoning-delta":
        reasoning += part.text;
        handlers.onReasoning(part.text);
        break;
      case "finish":
        // "length" is the signal that a Continue button is useful.
        usage = normaliseUsage(part.totalUsage);
        finishReason = part.finishReason;
        break;
      case "error":
        throw part.error instanceof Error ? part.error : new Error(String(part.error));
      default:
        break;
    }
  }

  return { text, reasoning, usage, finishReason };
}

/** First line of the opening message, trimmed to something sidebar-sized. */
export function deriveTitle(text: string): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  if (!line) return "New chat";
  return line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line;
}
