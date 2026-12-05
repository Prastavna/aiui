import { generateText, streamText } from "ai";
import { describe, expect, it } from "vite-plus/test";
import { classifyAttachment, unsupportedAttachmentReason } from "./attachments";
import { buildModelMessages, deriveTitle } from "./chat-engine";
import { inlineSegments, parseChangelog } from "./changelog";
import { chatToMarkdown, exportFileName, exportFileSlug } from "./export";
import { initHighlighter, renderMarkdown } from "./markdown";
import {
  choosePdfMode,
  describePdfError,
  formatPdfPages,
  isPdfBytes,
  normalizePdfText,
  PdfExtractionError,
  extractPdfText,
  textItemsToText,
} from "./pdf";
import { describeNoModels } from "./providers/availability";
import { duplicateHeaderNames, type HeaderRow, rowsToHeaders } from "./providers/headers";
import { sessionHeaders } from "./providers/presets";
import {
  discoverModels,
  explainNetworkError,
  isRetryableError,
  parseOpenCodeModelId,
  resolveModel,
} from "./providers/resolve";
import { readShareIntent } from "./share";
import { describeSpeechError, insertTranscript, isSpeechSupported } from "./speech";
import type { Message, ProviderConfig } from "./types";
import {
  combineUsage,
  estimateCost,
  formatCost,
  formatTokens,
  normaliseUsage,
  sumUsage,
} from "./usage";

function rows(...pairs: [string, string][]): HeaderRow[] {
  return pairs.map(([name, value], index) => ({ id: String(index), name, value }));
}

function message(partial: Partial<Message>): Message {
  return {
    id: partial.id ?? "m1",
    chatId: "c1",
    role: partial.role ?? "user",
    content: partial.content ?? "",
    attachments: partial.attachments ?? [],
    createdAt: partial.createdAt ?? 0,
    ...partial,
  };
}

describe("chatToMarkdown", () => {
  const chat = {
    id: "c1",
    title: "Debug the parser",
    createdAt: 0,
    updatedAt: 0,
    model: null,
    params: {},
  };

  it("writes a titled transcript with role headings", () => {
    const markdown = chatToMarkdown(chat, [
      message({ id: "1", role: "user", content: "Why does it fail?" }),
      message({
        id: "2",
        role: "assistant",
        content: "Because the input is empty.",
        model: { providerId: "p1", modelId: "gpt-test" },
      }),
    ]);

    expect(markdown).toContain("# Debug the parser");
    expect(markdown).toContain("## You\n\nWhy does it fail?");
    expect(markdown).toContain("## Assistant");
    expect(markdown).toContain("_Model: `gpt-test`_");
  });

  it("folds reasoning into a details block and keeps errors", () => {
    const markdown = chatToMarkdown(chat, [
      message({
        id: "1",
        role: "assistant",
        content: "Done.",
        reasoning: "Step one, step two.",
        error: "stream failed",
      }),
    ]);

    expect(markdown).toContain("<summary>Reasoning</summary>");
    expect(markdown).toContain("Step one, step two.");
    expect(markdown).toContain("> **Error:** stream failed");
  });

  it("names attachments without dumping their contents", () => {
    const markdown = chatToMarkdown(chat, [
      message({
        id: "1",
        content: "see file",
        attachments: [
          {
            id: "a1",
            name: "main.ts",
            mediaType: "text/plain",
            size: 10,
            kind: "text",
            text: "secret contents",
          },
          {
            id: "a2",
            name: "paper.pdf",
            mediaType: "application/pdf",
            size: 20,
            kind: "pdf",
            pageCount: 12,
            text: "page contents",
          },
        ],
      }),
    ]);

    expect(markdown).toContain("_Attachments: main.ts, paper.pdf (12 pages)_");
    expect(markdown).not.toContain("secret contents");
    expect(markdown).not.toContain("page contents");
  });
});

describe("export filenames", () => {
  it("slugifies titles for the filesystem", () => {
    expect(exportFileSlug("How do I… fix this?")).toBe("how-do-i-fix-this");
    expect(exportFileSlug("   ")).toBe("chat");
    expect(exportFileSlug("Café déjà vu")).toBe("cafe-deja-vu");
  });

  it("adds the date and extension", () => {
    const name = exportFileName("My chat", "md");
    expect(name).toMatch(/^my-chat-\d{4}-\d{2}-\d{2}\.md$/);
  });
});

describe("usage helpers", () => {
  it("normalises missing fields to zero and drops empty usage", () => {
    expect(normaliseUsage(undefined)).toBeUndefined();
    expect(normaliseUsage({ inputTokens: null, outputTokens: null })).toBeUndefined();
    expect(normaliseUsage({ inputTokens: 10, outputTokens: 5 })).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
    });
  });

  it("keeps reasoning and cached token details when present", () => {
    expect(
      normaliseUsage({
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
        outputTokenDetails: { reasoningTokens: 20 },
        inputTokenDetails: { cacheReadTokens: 40 },
      }),
    ).toEqual({
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      reasoningTokens: 20,
      cachedInputTokens: 40,
    });
  });

  it("formats token counts compactly", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(1200)).toBe("1.2k");
    expect(formatTokens(59_000)).toBe("59k");
    expect(formatTokens(1_200_000)).toBe("1.2M");
  });

  it("estimates cost from per-million prices", () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 500_000, totalTokens: 1_500_000 };
    expect(estimateCost(usage, { inputPerMillion: 3, outputPerMillion: 15 })).toBe(10.5);
    expect(estimateCost(usage, null)).toBeNull();
    expect(estimateCost(undefined, { inputPerMillion: 3, outputPerMillion: 15 })).toBeNull();
  });

  it("formats very small and very large costs", () => {
    expect(formatCost(0)).toBe("$0");
    expect(formatCost(0.00001)).toBe("<$0.0001");
    expect(formatCost(0.0021)).toBe("$0.0021");
    expect(formatCost(1.5)).toBe("$1.50");
  });

  it("combines usage when continuing a reply", () => {
    const first = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };
    const second = { inputTokens: 20, outputTokens: 8, totalTokens: 28 };
    expect(combineUsage(first, second)).toEqual({
      inputTokens: 30,
      outputTokens: 13,
      totalTokens: 43,
    });
    expect(combineUsage(undefined, second)).toBe(second);
    expect(combineUsage(first, undefined)).toBe(first);
  });

  it("sums usage across turns", () => {
    const total = sumUsage([
      { inputTokens: 10, outputTokens: 5, totalTokens: 15, reasoningTokens: 2 },
      undefined,
      { inputTokens: 20, outputTokens: 8, totalTokens: 28 },
    ]);
    expect(total).toEqual({
      inputTokens: 30,
      outputTokens: 13,
      totalTokens: 43,
      reasoningTokens: 2,
    });
  });
});

describe("readShareIntent", () => {
  it("combines shared text and URL", () => {
    expect(readShareIntent("?text=Hello&url=https%3A%2F%2Fexample.com")).toEqual({
      title: "",
      prompt: "Hello\n\nhttps://example.com",
    });
  });

  it("falls back to the title when there is no body", () => {
    expect(readShareIntent("?title=Interesting%20read")).toEqual({
      title: "Interesting read",
      prompt: "Interesting read",
    });
  });

  it("returns null for an ordinary visit", () => {
    expect(readShareIntent("")).toBeNull();
    expect(readShareIntent("?utm_source=x")).toBeNull();
  });
});

describe("isRetryableError", () => {
  it("treats rate limits, overload and network failures as retryable", () => {
    expect(isRetryableError(new Error("429 Too Many Requests"))).toBe(true);
    expect(isRetryableError(new Error("503 Service Unavailable"))).toBe(true);
    expect(isRetryableError(new Error("The model is overloaded"))).toBe(true);
    expect(isRetryableError(new Error("Failed to fetch"))).toBe(true);
    expect(isRetryableError(new Error("request timed out"))).toBe(true);
  });

  it("does not retry configuration mistakes", () => {
    expect(isRetryableError(new Error("401 Unauthorized — invalid api key"))).toBe(false);
    expect(isRetryableError(new Error("404 model not found"))).toBe(false);
    expect(isRetryableError(new Error("400 Bad Request"))).toBe(false);
  });
});

describe("classifyAttachment", () => {
  const file = (name: string, type: string, size = 10) => ({ name, type, size });

  it("accepts images and text MIME types", () => {
    expect(classifyAttachment(file("photo.png", "image/png"))).toBe("image");
    expect(classifyAttachment(file("notes.txt", "text/plain"))).toBe("text");
    expect(classifyAttachment(file("data.json", "application/json"))).toBe("text");
  });

  it("falls back to the extension when the MIME type is missing", () => {
    expect(classifyAttachment(file("main.ts", ""))).toBe("text");
    expect(classifyAttachment(file("README", ""))).toBe("text");
    expect(classifyAttachment(file("Dockerfile", "application/octet-stream"))).toBe("text");
  });

  it("accepts PDFs by MIME type or extension", () => {
    expect(classifyAttachment(file("paper.pdf", "application/pdf"))).toBe("pdf");
    expect(classifyAttachment(file("paper.pdf", ""))).toBe("pdf");
    expect(classifyAttachment(file("paper", "application/x-pdf"))).toBe("pdf");
  });

  it("refuses other binary formats instead of decoding them as text", () => {
    expect(classifyAttachment(file("report.docx", ""))).toBe("unsupported");
    expect(classifyAttachment(file("archive.zip", "application/zip"))).toBe("unsupported");
    expect(classifyAttachment(file("clip.mp3", "audio/mpeg"))).toBe("unsupported");
  });

  it("does not describe PDFs as unsupported", () => {
    const reason = unsupportedAttachmentReason(file("report.docx", "application/msword"));
    expect(reason).not.toContain("PDF");
    expect(reason).toContain("report.docx");
  });
});

describe("deriveTitle", () => {
  it("uses the first line", () => {
    expect(deriveTitle("Hello there\nsecond line")).toBe("Hello there");
  });

  it("truncates long titles", () => {
    const title = deriveTitle("x".repeat(100));
    expect(title.length).toBeLessThanOrEqual(61);
    expect(title.endsWith("…")).toBe(true);
  });

  it("falls back for empty input", () => {
    expect(deriveTitle("   ")).toBe("New chat");
  });
});

const TWO_PAGE_PDF = atob(
  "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MTI6Mjg6MzMrMDU6MzA8L3htcDpDcmVhdGVEYXRlPgo8eG1wOk1ldGFkYXRhRGF0ZT4yMDI2LTEyLTA1VDEyOjI4OjMzKzA1OjMwPC94bXA6TWV0YWRhdGFEYXRlPgo8eG1wOkNyZWF0b3JUb29sPlVua25vd25BcHBsaWNhdGlvbjwveG1wOkNyZWF0b3JUb29sPjwvcmRmOkRlc2NyaXB0aW9uPgo8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0iIiB4bWxuczp4bXBNTT0naHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wL21tLycgeG1wTU06RG9jdW1lbnRJRD0ndXVpZDpkNWNkNTA3Yi0yODk1LTExZmQtMDAwMC1jNjViMDZhY2FhOWEnLz4KPHJkZjpEZXNjcmlwdGlvbiByZGY6YWJvdXQ9IiIgeG1sbnM6eG1wTU09J2h0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9tbS8nIHhtcE1NOlJlbmRpdGlvbkNsYXNzPSdkZWZhdWx0Jy8+CjxyZGY6RGVzY3JpcHRpb24gcmRmOmFib3V0PSIiIHhtbG5zOnhtcE1NPSdodHRwOi8vbnMuYWRvYmUuY29tL3hhcC8xLjAvbW0vJyB4bXBNTTpWZXJzaW9uSUQ9JzEnLz4KPHJkZjpEZXNjcmlwdGlvbiByZGY6YWJvdXQ9IiIgeG1sbnM6ZGM9J2h0dHA6Ly9wdXJsLm9yZy9kYy9lbGVtZW50cy8xLjEvJyBkYzpmb3JtYXQ9J2FwcGxpY2F0aW9uL3BkZic+PGRjOnRpdGxlPjxyZGY6QWx0PjxyZGY6bGkgeG1sOmxhbmc9J3gtZGVmYXVsdCc+VW50aXRsZWQ8L3JkZjpsaT48L3JkZjpBbHQ+PC9kYzp0aXRsZT48L3JkZjpEZXNjcmlwdGlvbj4KPC9yZGY6UkRGPgo8L3g6eG1wbWV0YT4KICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgCiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAo8P3hwYWNrZXQgZW5kPSd3Jz8+CmVuZHN0cmVhbQplbmRvYmoKOCAwIG9iago8PC9GaWx0ZXIvRmxhdGVEZWNvZGUKL1R5cGUvT2JqU3RtCi9OIDYKL0ZpcnN0IDMxL0xlbmd0aCAxNzk+PnN0cmVhbQp4nH2OQQuCMBiG7/sV300jcPu2dBnioSQ7FIjZDzAdJISTOYP+fRvdOnR8Hh5e3gQYpCAAOaAEFMARJIgYHDOEVJIso7Uk0nV1nhMnf4yjfTurox4tPannS9mha2mjb+PQ6V4BbnxIm/ekqI8IvS5368kr/C5URvdLp0xYVmcoH3q2c2eGyboTEYsjXBF6MKq1gx6L1qqw2HHGE+QsRs63QqxZHAgWuOyi+79Fnn8AEnE+xgplbmRzdHJlYW0KZW5kb2JqCjE2IDAgb2JqCjw8Ci9UeXBlIC9YUmVmCi9TaXplIDE3Ci9Sb290IDEgMCBSIC9JbmZvIDIgMCBSCi9JRCBbPDNEODdBQjBCNDNCMDAxQUJGQkM0Njc2NUUzRjJGQjdBPjwzRDg3QUIwQjQzQjAwMUFCRkJDNDY3NjVFM0YyRkI3QT5dCi9JbmRleCBbMCAxNyBdCi9XIFsxIDIgMl0KL0ZpbHRlciAvRmxhdGVEZWNvZGUvTGVuZ3RoIDY5Cj4+CnN0cmVhbQp4nGNgYPj/n5GZm4GBiYGDgZWR6SQDAyPjGiDBEAERAxMsjFzLISxGRiZLkOx/CJcJRDAzMvsAxVjWAgnunQwMAHbbB+EKZW5kc3RyZWFtCmVuZG9iagpzdGFydHhyZWYKMzAwMQolJUVPRgo=",
);

describe("extractPdfText", () => {
  it("reads the text layer of a real two-page PDF", async () => {
    const bytes = Uint8Array.from(TWO_PAGE_PDF, (character) => character.charCodeAt(0));
    const result = await extractPdfText(new Blob([bytes], { type: "application/pdf" }));

    expect(result.pageCount).toBe(2);
    expect(result.text).toContain("PDF ingestion test page one.");
    expect(result.text).toContain("Second page text for extraction.");
    expect(result.emptyPages).toEqual([]);
    expect(result.truncated).toBe(false);
  }, 20_000);

  it("honours a signal that is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const bytes = Uint8Array.from(TWO_PAGE_PDF, (character) => character.charCodeAt(0));

    await expect(
      extractPdfText(new Blob([bytes], { type: "application/pdf" }), {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "aborted" });
  });
});

describe("PDF helpers", () => {
  it("detects the PDF signature instead of trusting the extension", () => {
    const bytes = new TextEncoder().encode("%PDF-1.7\n");
    expect(isPdfBytes(bytes)).toBe(true);
    expect(isPdfBytes(new TextEncoder().encode("junk%PDF-1.7\n"))).toBe(true);
    expect(isPdfBytes(new TextEncoder().encode("not a pdf"))).toBe(false);
    expect(isPdfBytes(new Uint8Array([0x25, 0x50]))).toBe(false);
  });

  it("normalizes line endings, control characters and hyphenation", () => {
    expect(normalizePdfText("exam-\r\nple\u0000\r\n\r\n\r\nnext")).toBe("example\n\nnext");
  });

  it("formats page markers for the model", () => {
    expect(
      formatPdfPages([
        { number: 1, text: "first" },
        { number: 2, text: "second" },
      ]),
    ).toBe("--- page 1 ---\nfirst\n\n--- page 2 ---\nsecond");
  });

  it("joins split ligature items without joining separate words", () => {
    const item = (str: string, x: number, width: number) => ({
      str,
      transform: [1, 0, 0, 1, x, 700],
      width,
      height: 12,
      hasEOL: false,
    });
    expect(textItemsToText([item("fi", 72, 6), item("fth", 78, 12)])).toBe("fifth");
    expect(textItemsToText([item("hello", 72, 30), item("world", 110, 30)])).toBe("hello world");
  });

  it("chooses native mode only for a poor text layer on a capable provider", () => {
    const healthy = { pageCount: 10, avgCharsPerPage: 1200, emptyPages: [] as number[] };
    const scanned = { pageCount: 10, avgCharsPerPage: 40, emptyPages: [1, 2, 3, 4] };
    const mixed = { pageCount: 10, avgCharsPerPage: 600, emptyPages: [2, 7, 9] };
    const shortLeaflet = { pageCount: 2, avgCharsPerPage: 30, emptyPages: [] as number[] };

    expect(choosePdfMode(healthy, true)).toBe("text");
    expect(choosePdfMode(scanned, true)).toBe("native");
    expect(choosePdfMode(mixed, true)).toBe("native");
    expect(choosePdfMode(shortLeaflet, true)).toBe("text");
    expect(choosePdfMode(scanned, false)).toBe("text");
  });

  it("explains extraction failures without leaking document text", () => {
    expect(describePdfError(new PdfExtractionError("password"))).toContain("password");
    expect(describePdfError(new PdfExtractionError("too-large"))).toContain("20 MB");
    expect(describePdfError(new Error("secret page text"))).not.toContain("secret page text");
  });
});

describe("buildModelMessages", () => {
  it("prepends the system prompt and maps roles", async () => {
    const result = await buildModelMessages(
      [
        message({ id: "1", role: "user", content: "hi" }),
        message({ id: "2", role: "assistant", content: "hello" }),
      ],
      "be terse",
      0,
    );

    expect(result).toEqual([
      { role: "system", content: "be terse" },
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ]);
  });

  it("omits the system message when the prompt is blank", async () => {
    const result = await buildModelMessages([message({ content: "hi" })], "   ", 0);
    expect(result).toHaveLength(1);
    expect(result[0].role).toBe("user");
  });

  it("drops failed and empty messages", async () => {
    const result = await buildModelMessages(
      [
        message({ id: "1", content: "kept" }),
        message({ id: "2", content: "boom", error: "429 rate limited" }),
        message({ id: "3", content: "   " }),
      ],
      "",
      0,
    );
    expect(result).toHaveLength(1);
    expect(result[0].content).toBe("kept");
  });

  it("applies the context limit to the most recent messages", async () => {
    const history = Array.from({ length: 10 }, (_, index) =>
      message({ id: String(index), content: `m${index}` }),
    );
    const result = await buildModelMessages(history, "", 3);
    expect(result.map((m) => m.content)).toEqual(["m7", "m8", "m9"]);
  });

  it("keeps the system prompt outside the context limit", async () => {
    const history = Array.from({ length: 5 }, (_, index) =>
      message({ id: String(index), content: `m${index}` }),
    );
    const result = await buildModelMessages(history, "sys", 2);
    expect(result[0]).toEqual({ role: "system", content: "sys" });
    expect(result).toHaveLength(3);
  });

  it("inlines text attachments in a named fence", async () => {
    const result = await buildModelMessages(
      [
        message({
          content: "explain this",
          attachments: [
            {
              id: "a1",
              name: "main.ts",
              mediaType: "text/plain",
              size: 10,
              kind: "text",
              text: "const x = 1;",
            },
          ],
        }),
      ],
      "",
      0,
    );

    expect(result[0].content).toBe('<file name="main.ts">\nconst x = 1;\n</file>\n\nexplain this');
  });

  it("emits image parts for image attachments", async () => {
    const result = await buildModelMessages(
      [
        message({
          content: "what is this",
          attachments: [
            {
              id: "a1",
              name: "shot.png",
              mediaType: "image/png",
              size: 4,
              kind: "image",
              blob: new Blob([new Uint8Array([1, 2, 3, 4])], {
                type: "image/png",
              }),
            },
          ],
        }),
      ],
      "",
      0,
    );

    const parts = result[0].content as {
      type: string;
      mediaType?: string;
      image?: Uint8Array;
      text?: string;
    }[];
    expect(parts[0].type).toBe("image");
    expect(parts[0].mediaType).toBe("image/png");
    expect(Array.from(parts[0].image as Uint8Array)).toEqual([1, 2, 3, 4]);
    expect(parts[1]).toEqual({ type: "text", text: "what is this" });
  });

  it("keeps a PDF-only message and inlines its page-fenced text", async () => {
    const result = await buildModelMessages(
      [
        message({
          content: "",
          attachments: [
            {
              id: "p1",
              name: "paper.pdf",
              mediaType: "application/pdf",
              size: 100,
              kind: "pdf",
              pageCount: 2,
              pdfMode: "text",
              text: "--- page 1 ---\nfirst\n\n--- page 2 ---\nsecond",
            },
          ],
        }),
      ],
      "",
      0,
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      role: "user",
      content:
        '<file name="paper.pdf" type="pdf" pages="2">\n--- page 1 ---\nfirst\n\n--- page 2 ---\nsecond\n</file>',
    });
  });

  it("emits a file part for a native PDF when the provider supports it", async () => {
    const result = await buildModelMessages(
      [
        message({
          content: "summarize",
          attachments: [
            {
              id: "p1",
              name: "paper.pdf",
              mediaType: "application/pdf",
              size: 4,
              kind: "pdf",
              pageCount: 2,
              pdfMode: "native",
              blob: new Blob([new Uint8Array([1, 2, 3, 4])], {
                type: "application/pdf",
              }),
            },
          ],
        }),
      ],
      "",
      0,
      { nativePdf: true },
    );

    const parts = result[0].content as {
      type: string;
      mediaType?: string;
      filename?: string;
      data?: Uint8Array;
      text?: string;
    }[];
    expect(parts[0]).toMatchObject({
      type: "file",
      mediaType: "application/pdf",
      filename: "paper.pdf",
    });
    expect(Array.from(parts[0].data as Uint8Array)).toEqual([1, 2, 3, 4]);
    expect(parts[1]).toEqual({ type: "text", text: "summarize" });
  });

  it("falls back to extracted text when native PDF is unavailable", async () => {
    const result = await buildModelMessages(
      [
        message({
          content: "",
          attachments: [
            {
              id: "p1",
              name: "scan.pdf",
              mediaType: "application/pdf",
              size: 4,
              kind: "pdf",
              pageCount: 1,
              pdfMode: "native",
              text: "--- page 1 ---\nrecovered text",
              blob: new Blob([new Uint8Array([1, 2, 3, 4])], {
                type: "application/pdf",
              }),
            },
          ],
        }),
      ],
      "",
      0,
      { nativePdf: false },
    );

    expect(typeof result[0].content).toBe("string");
    expect(result[0].content).toContain("recovered text");
  });

  it("falls back to text when a native PDF exceeds the provider page limit", async () => {
    const result = await buildModelMessages(
      [
        message({
          content: "",
          attachments: [
            {
              id: "p1",
              name: "long.pdf",
              mediaType: "application/pdf",
              size: 4,
              kind: "pdf",
              pageCount: 200,
              pdfMode: "native",
              text: "--- page 1 ---\nstill searchable",
              blob: new Blob([new Uint8Array([1, 2, 3, 4])], {
                type: "application/pdf",
              }),
            },
          ],
        }),
      ],
      "",
      0,
      { nativePdf: true, nativePdfMaxPages: 100, nativePdfMaxBytes: 20 * 1024 * 1024 },
    );

    expect(typeof result[0].content).toBe("string");
    expect(result[0].content).toContain("still searchable");
  });

  it("explains a fully textless PDF instead of sending empty page markers", async () => {
    const result = await buildModelMessages(
      [
        message({
          content: "",
          attachments: [
            {
              id: "p1",
              name: "scan.pdf",
              mediaType: "application/pdf",
              size: 4,
              kind: "pdf",
              pageCount: 2,
              pdfMode: "native",
              text: "--- page 1 ---\n\n--- page 2 ---",
            },
          ],
        }),
      ],
      "",
      0,
      { nativePdf: false },
    );

    expect(result[0].content).toBe(
      "[No text could be extracted from scan.pdf. It may be a scanned PDF.]",
    );
  });
});

describe("explainNetworkError", () => {
  it("explains opaque failures against a remote host as CORS", () => {
    const message = explainNetworkError(
      new TypeError("Failed to fetch"),
      "https://api.example.com/v1",
    );
    expect(message).toContain("CORS");
  });

  it("points at the local server for localhost", () => {
    const message = explainNetworkError(
      new TypeError("Failed to fetch"),
      "http://localhost:11434/v1",
    );
    expect(message).toContain("OLLAMA_ORIGINS");
    expect(message).toContain("opencode service set cors");
    expect(message).not.toContain("CORS");
  });

  it("passes through errors that already say something useful", () => {
    const message = explainNetworkError(
      new Error("401 Unauthorized — invalid api key"),
      "https://api.example.com/v1",
    );
    expect(message).toBe("401 Unauthorized — invalid api key");
  });
});

describe("describeNoModels", () => {
  function provider(partial: Partial<ProviderConfig>): ProviderConfig {
    return {
      id: partial.id ?? "p1",
      presetId: partial.presetId ?? "anthropic",
      label: partial.label ?? "Anthropic",
      protocol: partial.protocol ?? "anthropic",
      baseUrl: partial.baseUrl ?? "https://api.anthropic.com/v1",
      apiKey: partial.apiKey ?? "sk-test",
      headers: partial.headers ?? {},
      enabled: partial.enabled ?? true,
      cachedModels: partial.cachedModels ?? [],
      cachedModelsAt: null,
      createdAt: 0,
      ...partial,
    };
  }

  it("reports an empty provider list", () => {
    expect(describeNoModels([])).toBe("No providers configured yet.");
  });

  it("reports providers that are all switched off", () => {
    expect(describeNoModels([provider({ enabled: false })])).toBe(
      "Every provider is switched off.",
    );
  });

  it("names a provider missing a key the preset requires", () => {
    expect(describeNoModels([provider({ apiKey: "" })])).toBe("Anthropic still needs an API key.");
  });

  it("names a provider missing a base URL", () => {
    expect(
      describeNoModels([provider({ presetId: "custom", label: "Gateway", baseUrl: "" })]),
    ).toBe("Gateway still needs a base URL.");
  });

  it("points a configured but undiscovered provider at Fetch models", () => {
    expect(describeNoModels([provider({ presetId: "custom", label: "Gateway" })])).toContain(
      "Fetch models",
    );
  });

  it("joins several provider names", () => {
    expect(
      describeNoModels([
        provider({ id: "a", label: "One", apiKey: "" }),
        provider({ id: "b", label: "Two", apiKey: "" }),
      ]),
    ).toBe("One and Two still needs an API key.");
  });
});

describe("sessionHeaders", () => {
  it("gives OpenCode Go the chat id as its session", () => {
    expect(sessionHeaders("opencode-go", "chat-1")).toEqual({ "x-opencode-session": "chat-1" });
  });

  it("adds nothing for presets that don't route by session", () => {
    expect(sessionHeaders("openai", "chat-1")).toEqual({});
  });
});

describe("OpenCode server provider", () => {
  const config: ProviderConfig = {
    id: "p-local",
    presetId: "opencode-local",
    label: "OpenCode server (local)",
    protocol: "opencode-server",
    baseUrl: "http://127.0.0.1:49374",
    apiKey: "secret",
    headers: {},
    enabled: true,
    cachedModels: [],
    cachedModelsAt: null,
    createdAt: 0,
  };

  function requestUrl(input: Parameters<typeof fetch>[0]): string {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    return input.url;
  }

  function stubFetch(handler: (url: string, init: RequestInit | undefined) => Response) {
    const original = globalThis.fetch;
    globalThis.fetch = (async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => handler(requestUrl(input), init)) as typeof fetch;
    return () => {
      globalThis.fetch = original;
    };
  }

  it("splits a namespaced model id", () => {
    expect(parseOpenCodeModelId("opencode-go/glm-5.3")).toEqual({
      providerID: "opencode-go",
      id: "glm-5.3",
    });
  });

  it("rejects an id with no provider prefix", () => {
    expect(() => parseOpenCodeModelId("glm-5.3")).toThrow(/provider prefix/);
  });

  it("discovers chat models with their provider prefix", async () => {
    const restore = stubFetch(
      () =>
        new Response(
          JSON.stringify({
            data: [
              { providerID: "opencode-go", modelID: "glm-5.3", type: "chat", enabled: true },
              { providerID: "opencode", modelID: "zeta", type: "chat", enabled: true },
              { providerID: "opencode-go", modelID: "embed", type: "embedding", enabled: true },
              { providerID: "opencode-go", modelID: "off", type: "chat", enabled: false },
            ],
          }),
          { status: 200 },
        ),
    );
    try {
      expect(await discoverModels(config)).toEqual(["opencode-go/glm-5.3", "opencode/zeta"]);
    } finally {
      restore();
    }
  });

  it("builds the local request with Basic auth and the model ref", async () => {
    let seen: { url: string; body: unknown; auth: string | null } | undefined;
    const restore = stubFetch((url, init) => {
      seen = {
        url,
        body: JSON.parse(typeof init?.body === "string" ? init.body : ""),
        auth: new Headers(init?.headers).get("authorization"),
      };
      return new Response(JSON.stringify({ data: { text: "ok" } }), { status: 200 });
    });
    try {
      const result = await generateText({
        model: resolveModel(config, "opencode-go/glm-5.3"),
        prompt: "Reply with ok",
      });
      expect(result.text).toBe("ok");
      expect(seen).toEqual({
        url: "http://127.0.0.1:49374/api/experimental/generate/text",
        body: {
          prompt: "User: Reply with ok",
          model: { providerID: "opencode-go", id: "glm-5.3" },
        },
        auth: `Basic ${btoa("opencode:secret")}`,
      });
    } finally {
      restore();
    }
  });

  it("streams the whole answer as one delta", async () => {
    const restore = stubFetch(
      () => new Response(JSON.stringify({ data: { text: "whole answer" } }), { status: 200 }),
    );
    try {
      const result = streamText({
        model: resolveModel(config, "opencode-go/glm-5.3"),
        prompt: "Reply with ok",
      });
      let text = "";
      for await (const delta of result.textStream) text += delta;
      expect(text).toBe("whole answer");
    } finally {
      restore();
    }
  });
});

describe("rowsToHeaders", () => {
  it("collapses rows into a record, trimming names", () => {
    expect(
      rowsToHeaders(rows(["X-Title", "aiui"], ["  HTTP-Referer  ", "https://x.test"])),
    ).toEqual({ "X-Title": "aiui", "HTTP-Referer": "https://x.test" });
  });

  it("keeps a half-typed row out of the config instead of failing", () => {
    expect(rowsToHeaders(rows(["", "orphan value"], ["X-Ok", "yes"]))).toEqual({ "X-Ok": "yes" });
  });

  it("drops names fetch would throw on", () => {
    expect(rowsToHeaders(rows(["Bad Name", "v"], ["Also:Bad", "v"], ["Fine", "v"]))).toEqual({
      Fine: "v",
    });
  });

  it("lets the last row win a repeated name", () => {
    expect(rowsToHeaders(rows(["X-Key", "first"], ["X-Key", "second"]))).toEqual({
      "X-Key": "second",
    });
  });

  it("preserves an empty value, which is a legal header", () => {
    expect(rowsToHeaders(rows(["X-Empty", ""]))).toEqual({ "X-Empty": "" });
  });
});

describe("duplicateHeaderNames", () => {
  it("compares case-insensitively, as the transport does", () => {
    expect(duplicateHeaderNames(rows(["X-Key", "a"], ["x-key", "b"]))).toEqual(["X-Key"]);
  });

  it("reports nothing for distinct names", () => {
    expect(duplicateHeaderNames(rows(["A", "1"], ["B", "2"]))).toEqual([]);
  });

  it("ignores blank rows", () => {
    expect(duplicateHeaderNames(rows(["", "1"], ["", "2"]))).toEqual([]);
  });
});

describe("insertTranscript", () => {
  it("inserts into an empty composer", () => {
    expect(insertTranscript("", "hello there", 0, 0)).toEqual({
      value: "hello there",
      caret: 11,
    });
  });

  it("adds a space when the caret follows a word", () => {
    expect(insertTranscript("Ask me", "anything", 6, 6)).toEqual({
      value: "Ask me anything",
      caret: 15,
    });
  });

  it("does not add a space next to existing whitespace or punctuation", () => {
    expect(insertTranscript("One. ", "Two", 5, 5)).toEqual({ value: "One. Two", caret: 8 });
    expect(insertTranscript("Done.", "next", 0, 0)).toEqual({ value: "next Done.", caret: 5 });
  });

  it("replaces a selection instead of duplicating it", () => {
    expect(insertTranscript("hello world", "there", 6, 11)).toEqual({
      value: "hello there",
      caret: 11,
    });
  });

  it("collapses whitespace inside a phrase", () => {
    expect(insertTranscript("", "  hello   world ", 0, 0).value).toBe("hello world");
  });

  it("ignores an empty transcript", () => {
    expect(insertTranscript("keep", "   ", 4, 4)).toEqual({ value: "keep", caret: 4 });
  });
});

describe("describeSpeechError", () => {
  it("explains a blocked microphone", () => {
    expect(describeSpeechError("not-allowed")).toContain("Microphone access");
  });

  it("stays quiet for pauses and our own stops", () => {
    expect(describeSpeechError("no-speech")).toBeNull();
    expect(describeSpeechError("aborted")).toBeNull();
  });
});

describe("isSpeechSupported", () => {
  it("is false without a browser recognition API", () => {
    expect(isSpeechSupported()).toBe(false);
  });
});

describe("renderMarkdown", () => {
  it("escapes raw HTML from model output", () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)">');
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("wraps fenced code with a language label and copy button", () => {
    const html = renderMarkdown("```ts\nconst x = 1;\n```");
    expect(html).toContain('class="md-code"');
    expect(html).toContain("md-copy");
    expect(html).toContain(">ts<");
  });

  it("marks external links safe", () => {
    const html = renderMarkdown("[link](https://example.com)");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it("highlights known languages once the highlighter loads", async () => {
    await initHighlighter();
    const html = renderMarkdown("```ts\nconst x = 1;\n```");
    // Shiki emits inline colors; the plain fallback has no style attribute.
    expect(html).toContain("shiki");
    expect(html).toContain("style=");
  });

  it("resolves fence aliases to a loaded grammar", async () => {
    await initHighlighter();
    const aliased = renderMarkdown("```js\nconst x = 1;\n```");
    expect(aliased).toContain("style=");
  });

  it("falls back to escaped plain text for unknown languages", () => {
    const html = renderMarkdown("```brainfuck\n+[-<]>\n```");
    expect(html).toContain("md-code");
    expect(html).toContain("+[-&lt;]&gt;");
  });
});

describe("changelog", () => {
  it("parses release headings, dates, sections, and wrapped bullets", () => {
    const releases = parseChangelog(`# Changelog

## [1.2.0] - 2026-01-02

### Added
- A feature that wraps
  onto a second line.
- Another feature.

### Fixed
- A bug.

## Unreleased

### Changed
- Something upcoming.
`);

    expect(releases).toHaveLength(2);
    expect(releases[0]).toMatchObject({
      version: "1.2.0",
      date: "2026-01-02",
    });
    expect(releases[0].sections.map((section) => section.title)).toEqual(["Added", "Fixed"]);
    expect(releases[0].sections[0].items).toEqual([
      "A feature that wraps onto a second line.",
      "Another feature.",
    ]);
    expect(releases[1].version).toBe("Unreleased");
    expect(releases[1].date).toBeNull();
  });

  it("splits inline code and bold without emitting markup", () => {
    expect(inlineSegments("Use `Cmd+K` for **search**.")).toEqual([
      { text: "Use " },
      { text: "Cmd+K", code: true },
      { text: " for " },
      { text: "search", strong: true },
      { text: "." },
    ]);
  });
});
