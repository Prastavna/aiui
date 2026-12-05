import type { Chat, Message } from "./types";

/**
 * A single conversation as Markdown.
 *
 * The JSON export is a backup format; this is the one you paste into a note,
 * a ticket, or a pull request. Reasoning is kept inside a collapsed details
 * block so it doesn't dominate the transcript.
 */
export function chatToMarkdown(chat: Chat, messages: Message[]): string {
  const lines: string[] = [`# ${chat.title.trim() || "Untitled chat"}`, ""];
  lines.push(`_Exported ${new Date().toLocaleString()} · ${messages.length} messages_`, "");

  for (const message of messages) {
    const heading =
      message.role === "assistant" ? "Assistant" : message.role === "user" ? "You" : "System";
    lines.push(`## ${heading}`, "");

    if (message.model) {
      lines.push(`_Model: \`${message.model.modelId}\`_`, "");
    }

    const documentAttachments = message.attachments.filter(
      (attachment) => attachment.kind === "text" || attachment.kind === "pdf",
    );
    if (documentAttachments.length) {
      const labels = documentAttachments.map((attachment) =>
        attachment.kind === "pdf" && attachment.pageCount
          ? `${attachment.name} (${attachment.pageCount} pages)`
          : attachment.name,
      );
      lines.push(`_Attachments: ${labels.join(", ")}_`, "");
    }

    if (message.reasoning?.trim()) {
      lines.push(
        "<details>",
        "<summary>Reasoning</summary>",
        "",
        message.reasoning.trim(),
        "",
        "</details>",
        "",
      );
    }

    lines.push(message.content.trim() || "_No text_", "");

    if (message.error) {
      lines.push(`> **Error:** ${message.error}`, "");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

/** Filesystem-safe, still readable: "How do I…?" becomes "how-do-i". */
export function exportFileSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "chat";
}

export function exportFileName(title: string, extension: string): string {
  const date = new Date().toISOString().slice(0, 10);
  return `${exportFileSlug(title)}-${date}.${extension}`;
}

/** Browser-only: turns a string into a download without a server. */
export function downloadText(filename: string, text: string, mimeType = "text/markdown"): void {
  const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
