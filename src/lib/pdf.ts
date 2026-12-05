/**
 * Client-side PDF text extraction.
 *
 * PDFs used to be refused outright because decoding them as UTF-8 produced
 * mojibake. This module reads the text layer in a pdf.js worker instead, keeps
 * the original bytes available for a provider-native fallback, and reports
 * enough quality information to tell a real document from a scan.
 */

/** No browser tab needs to hold a bigger file than this to read its text. */
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
/** Long reports still fit; a 1,000-page book would freeze the tab. */
export const MAX_PDF_PAGES = 200;
/** About 100k tokens, close to a large model context window. */
export const MAX_PDF_TEXT_CHARS = 400_000;
/** Total budget for one extraction, not per page. */
export const PDF_TIMEOUT_MS = 90_000;
/** A page with less text than this is probably a scan or a full-page image. */
export const EMPTY_PAGE_CHARS = 20;
/** big-AGI's heuristic: below this, the document is probably scanned. */
export const PDF_SCAN_THRESHOLD = 160;
/** If this fraction of pages has no text, a native PDF is more faithful. */
export const PDF_EMPTY_PAGE_RATIO = 0.25;

export type PdfErrorCode = "not-pdf" | "password" | "corrupt" | "too-large" | "timeout" | "aborted";

export class PdfExtractionError extends Error {
  readonly code: PdfErrorCode;

  constructor(code: PdfErrorCode, message?: string) {
    super(message ?? code);
    this.name = "PdfExtractionError";
    this.code = code;
  }
}

export interface PdfPageText {
  number: number;
  text: string;
}

export interface PdfExtraction {
  pageCount: number;
  pages: PdfPageText[];
  /** Page-fenced text ready to wrap in a <file> block. */
  text: string;
  emptyPages: number[];
  avgCharsPerPage: number;
  truncated: boolean;
  warnings: string[];
}

export interface ExtractPdfOptions {
  signal?: AbortSignal;
  maxPages?: number;
  maxChars?: number;
  onProgress?: (page: number, total: number) => void;
}

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
  height?: number;
}

interface PdfTextContentChunk {
  items?: PdfTextItem[];
  lang?: string | null;
}

interface PdfPageLike {
  streamTextContent?: () => ReadableStream;
  getTextContent?: () => Promise<PdfTextContentChunk>;
  cleanup?: () => Promise<void> | void;
}

interface PdfDocumentLike {
  numPages: number;
  getPage: (page: number) => Promise<PdfPageLike>;
  cleanup?: () => Promise<void>;
}

interface PdfLoadingTaskLike {
  promise: Promise<PdfDocumentLike>;
  destroy: () => Promise<void>;
}

/** True when the bytes contain the PDF signature, not just a .pdf name. */
export function isPdfBytes(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length - 4, 1024);
  for (let index = 0; index < limit; index += 1) {
    if (
      bytes[index] === 0x25 && // %
      bytes[index + 1] === 0x50 && // P
      bytes[index + 2] === 0x44 && // D
      bytes[index + 3] === 0x46 && // F
      bytes[index + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

/**
 * WebKit did not implement ReadableStream async iteration for a long time,
 * and pdf.js's getTextContent() uses `for await`. Mutating the prototype is
 * not pretty, but it is the smallest fix and is what other PDF apps ship.
 */
export function ensureStreamAsyncIterator(): void {
  if (typeof ReadableStream === "undefined") return;
  const prototype = ReadableStream.prototype as ReadableStream & {
    [Symbol.asyncIterator]?: () => AsyncIterableIterator<unknown>;
  };
  if (Symbol.asyncIterator in prototype) return;

  Object.defineProperty(prototype, Symbol.asyncIterator, {
    writable: true,
    configurable: true,
    value(this: ReadableStream) {
      const reader = this.getReader();
      let finished = false;
      const release = () => {
        if (finished) return;
        finished = true;
        reader.releaseLock();
      };
      return {
        async next() {
          if (finished) return { done: true, value: undefined };
          try {
            const result = await reader.read();
            if (result.done) {
              release();
              return { done: true, value: undefined };
            }
            return { done: false, value: result.value };
          } catch (error) {
            release();
            throw error;
          }
        },
        async return(value?: unknown) {
          if (finished) return { done: true, value };
          try {
            await reader.cancel();
          } finally {
            release();
          }
          return { done: true, value };
        },
        [Symbol.asyncIterator]() {
          return this;
        },
      };
    },
  });
}

/**
 * Read one page's text without calling getTextContent(), which breaks on
 * Safari. streamTextContent() returns a normal ReadableStream, and getReader()
 * is supported everywhere.
 */
async function readPageChunks(page: PdfPageLike, signal: AbortSignal): Promise<PdfTextItem[]> {
  const stream = page.streamTextContent?.();
  if (!stream) {
    const content = await page.getTextContent?.();
    return content?.items ?? [];
  }

  const reader = stream.getReader();
  const items: PdfTextItem[] = [];
  try {
    for (;;) {
      if (signal.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new PdfExtractionError("aborted");
      }
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as PdfTextContentChunk;
      if (chunk.items?.length) items.push(...chunk.items);
    }
  } finally {
    reader.releaseLock();
  }
  return items;
}

/** Rebuild lines from pdf.js text items, which arrive in content-stream order. */
export function textItemsToText(items: PdfTextItem[]): string {
  let text = "";
  let lastY: number | null = null;
  let previousX: number | null = null;
  let previousWidth: number | null = null;
  let previousHeight: number | null = null;

  for (const item of items) {
    const value = item.str ?? "";
    if (!value) continue;

    const x = item.transform?.[4];
    const y = item.transform?.[5];
    const lineBreak = lastY !== null && typeof y === "number" && Math.abs(y - lastY) > 2;

    if (lineBreak && !text.endsWith("\n")) {
      text += "\n";
    } else if (
      text &&
      !text.endsWith("\n") &&
      !/\s$/.test(text) &&
      !/^[\s.,;:!?%)\]}…]/.test(value)
    ) {
      // pdf.js sometimes splits a ligature ("fi" + "fth") into adjacent items
      // with almost no gap. Use the measured gap to avoid turning that into
      // "fi fth", while still separating real words.
      const gap =
        typeof x === "number" && previousX !== null && previousWidth !== null
          ? x - (previousX + previousWidth)
          : null;
      const height = item.height ?? previousHeight ?? 0;
      const splitLigature = gap !== null && gap >= -0.5 && height > 0 && gap < height * 0.2;
      if (!splitLigature) text += " ";
    }

    text += value;
    if (item.hasEOL) text += "\n";
    if (typeof y === "number") lastY = y;
    previousX = typeof x === "number" ? x : null;
    previousWidth = typeof item.width === "number" ? item.width : null;
    previousHeight = typeof item.height === "number" ? item.height : null;
  }

  return text;
}

/** Normalize extraction output without changing its meaning. */
export function normalizePdfText(input: string): string {
  return stripControlCharacters(input)
    .replace(/\r\n?/g, "\n")
    .replace(/([A-Za-z])-\n([a-z])/g, "$1$2")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Remove NUL and other control characters, keeping tabs and newlines. */
function stripControlCharacters(input: string): string {
  let output = "";
  for (const character of input) {
    const code = character.charCodeAt(0);
    if (code === 9 || code === 10 || code === 13) {
      output += character;
    } else if (code >= 32 && code !== 127) {
      output += character;
    }
  }
  return output;
}

/** Page markers let the model cite a page and let the UI explain truncation. */
export function formatPdfPages(pages: PdfPageText[]): string {
  return pages.map((page) => `--- page ${page.number} ---\n${page.text}`).join("\n\n");
}

/**
 * Text is the default because it is cheap and universal. A document with no
 * usable text layer is sent natively only when the provider can accept it.
 */
export function choosePdfMode(
  extraction: Pick<PdfExtraction, "pageCount" | "avgCharsPerPage" | "emptyPages">,
  nativeAvailable: boolean,
): "text" | "native" {
  if (!nativeAvailable) return "text";
  const textlessRatio = extraction.pageCount
    ? extraction.emptyPages.length / extraction.pageCount
    : 0;
  // A two-page leaflet with a short paragraph is not a scan; require either a
  // meaningful share of textless pages, or enough pages to judge an average.
  if (textlessRatio >= PDF_EMPTY_PAGE_RATIO) return "native";
  return extraction.pageCount >= 3 && extraction.avgCharsPerPage < PDF_SCAN_THRESHOLD
    ? "native"
    : "text";
}

/** User-facing explanation. Never include extracted page text in an error. */
export function describePdfError(error: unknown): string {
  if (!(error instanceof PdfExtractionError)) {
    return "Couldn't read this PDF. It may be damaged or in an unusual format.";
  }
  switch (error.code) {
    case "not-pdf":
      return "This file doesn't look like a valid PDF.";
    case "password":
      return "This PDF is password-protected. Remove the password in a PDF reader and try again.";
    case "too-large":
      return `This PDF is larger than ${Math.round(MAX_PDF_BYTES / (1024 * 1024))} MB.`;
    case "timeout":
      return "Reading this PDF took too long. Try a smaller file or split it into sections.";
    case "aborted":
      return "Reading this PDF was cancelled.";
    case "corrupt":
    default:
      return "Couldn't read this PDF. It may be damaged or in an unusual format.";
  }
}

function mapPdfError(error: unknown): PdfExtractionError {
  if (error instanceof PdfExtractionError) return error;
  const name = (error as { name?: string } | null)?.name;
  if (name === "PasswordException") {
    return new PdfExtractionError("password", "This PDF is password-protected.");
  }
  if (name === "InvalidPDFException" || name === "MissingPDFException") {
    return new PdfExtractionError("corrupt", "This PDF is damaged.");
  }
  if (name === "AbortException") {
    return new PdfExtractionError("aborted", "PDF reading was cancelled.");
  }
  return new PdfExtractionError("corrupt", "PDF reading failed.");
}

/**
 * Extract the text layer of a PDF in the browser.
 *
 * The original file is not uploaded anywhere. The caller decides afterwards
 * whether to inline `text` or send the original blob as a native file part.
 */
export async function extractPdfText(
  file: Blob,
  options: ExtractPdfOptions = {},
): Promise<PdfExtraction> {
  if (file.size > MAX_PDF_BYTES) {
    throw new PdfExtractionError("too-large");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isPdfBytes(bytes)) {
    throw new PdfExtractionError("not-pdf");
  }
  if (options.signal?.aborted) {
    throw new PdfExtractionError("aborted");
  }

  ensureStreamAsyncIterator();
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

  if (typeof window !== "undefined") {
    const worker = await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url");
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  }

  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (options.signal?.aborted) {
    throw new PdfExtractionError("aborted");
  }
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, PDF_TIMEOUT_MS);

  const throwIfAborted = () => {
    if (!controller.signal.aborted) return;
    throw new PdfExtractionError(timedOut ? "timeout" : "aborted");
  };

  let loadingTask: PdfLoadingTaskLike | null = null;
  let doc: PdfDocumentLike | null = null;

  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => {
        reject(new PdfExtractionError(timedOut ? "timeout" : "aborted"));
      },
      { once: true },
    );
  });

  try {
    loadingTask = pdfjs.getDocument({
      data: bytes,
      disableFontFace: true,
      useSystemFonts: false,
      stopAtErrors: false,
      isOffscreenCanvasSupported: false,
      isImageDecoderSupported: false,
    }) as unknown as PdfLoadingTaskLike;

    doc = await Promise.race([loadingTask.promise, aborted]);
    throwIfAborted();

    if (doc.numPages === 0) {
      throw new PdfExtractionError("corrupt");
    }

    const maxPages = Math.min(options.maxPages ?? MAX_PDF_PAGES, doc.numPages);
    const maxChars = options.maxChars ?? MAX_PDF_TEXT_CHARS;
    const pages: PdfPageText[] = [];
    const warnings: string[] = [];
    let charCount = 0;
    let truncated = false;

    for (let number = 1; number <= maxPages; number += 1) {
      throwIfAborted();
      const page = await doc.getPage(number);
      try {
        const items = await readPageChunks(page, controller.signal);
        const text = normalizePdfText(textItemsToText(items));
        if (charCount + text.length > maxChars) {
          if (pages.length === 0) {
            const clipped = text.slice(0, maxChars);
            pages.push({ number, text: clipped });
            charCount += clipped.length;
          }
          truncated = true;
          break;
        }
        pages.push({ number, text });
        charCount += text.length;
        options.onProgress?.(number, maxPages);
      } finally {
        try {
          await page.cleanup?.();
        } catch {
          // Cleanup is best-effort; the page is already released.
        }
      }
    }

    if (doc.numPages > maxPages) {
      truncated = true;
      warnings.push(`Only the first ${maxPages} of ${doc.numPages} pages were read.`);
    }
    if (truncated && !warnings.length) {
      warnings.push("The extracted text was truncated at the character limit.");
    }

    const emptyPages = pages
      .filter((page) => page.text.length < EMPTY_PAGE_CHARS)
      .map((page) => page.number);
    const avgCharsPerPage = pages.length ? charCount / pages.length : 0;

    const textlessRatio = pages.length ? emptyPages.length / pages.length : 0;
    const looksScanned =
      textlessRatio >= PDF_EMPTY_PAGE_RATIO ||
      (pages.length >= 3 && avgCharsPerPage < PDF_SCAN_THRESHOLD);
    if (looksScanned) {
      warnings.push(
        emptyPages.length
          ? `${emptyPages.length} ${emptyPages.length === 1 ? "page has" : "pages have"} little or no text. This may be a scanned PDF.`
          : "Very little text was extracted. This may be a scanned PDF.",
      );
    }

    return {
      pageCount: doc.numPages,
      pages,
      text: formatPdfPages(pages),
      emptyPages,
      avgCharsPerPage,
      truncated,
      warnings,
    };
  } catch (error) {
    if (timedOut) throw new PdfExtractionError("timeout");
    throw mapPdfError(error);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    if (doc?.cleanup) await doc.cleanup().catch(() => undefined);
    if (loadingTask) await loadingTask.destroy().catch(() => undefined);
  }
}
