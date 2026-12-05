# PDF ingestion — implementation plan

Status: proposal
Scope: attaching PDFs to a chat turn and getting their content to the model.
Out of scope: PDF generation, RAG/embeddings, server-side parsing, OCR (deferred).

## 1. Goal and constraints

aiui is a client-only chat UI. There is no backend to parse files, and the
product promise is that history and attachments live in the browser. PDF
support therefore has to work **in the page**, while still working across every
provider the app supports.

The current code deliberately refuses PDFs in `src/lib/attachments.ts` so a
binary is never decoded as UTF-8 and sent as mojibake. This plan replaces that
guard with a real extractor; other binaries stay refused.

Hard constraints:

- Must work with `opencode-server`, which is text-only
  (`assertTextOnly()` in `src/lib/providers/resolve.ts`), and with ordinary
  `openai-compatible` local servers that do not accept file parts.
- Must not regress the initial bundle or first paint.
- Must not rely on provider-specific PDF support for the default path.
- Must keep the privacy story: a PDF is read locally unless the user explicitly
  chooses to send the original.
- This is **attach-to-a-chat**, not a document library or RAG index. Large
  corpora and embeddings are a separate product.

## 2. How projects on the internet handle PDFs

The online projects split into three broad patterns: server-side document
pipelines, client-side extraction, and provider-native file parts. The useful
lesson is that mature products combine all three and route per file, per model.

| Project                       | Approach                                                                                                                                                                                                                                                                                                                                                                                           | Lesson for aiui                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Open WebUI**                | Default documents go through a server-side loader (`pypdf`, plus optional Docling, Tika, Mistral OCR, MinerU). In **temporary chats**, extraction runs in the browser for privacy. A separate `native_file_input` capability forwards raw PDFs to OpenAI Responses instead of extracting them. OCR is off by default, so scanned pages can silently yield no text.                                 | Server-side extraction is the easy path but contradicts aiui's no-backend model. Keep "extract locally" and "send raw file" as two explicit modes, not one. Scanned pages need their own signal. [Docs](https://docs.openwebui.com/features/chat-conversations/rag/document-extraction) · [native file commit](https://github.com/open-webui/open-webui/commit/cda172dabab1f292caf7905d972ab751d7c6b7d1)                                        |
| **LibreChat**                 | Routes each file: PDFs go to the provider natively when the endpoint supports it, otherwise through a built-in `pdfjs-dist` parser (15 MB, page-by-page, text layer only). Optional Mistral OCR handles scans. Text is truncated at 100k tokens. Unsupported custom endpoints fall back to text because a native PDF part can otherwise break every subsequent message.                            | This is the closest match to aiui's multi-provider situation: a capability check plus a text fallback. Native PDF must never be sent to a provider that cannot take it. [Upload as text](https://www.librechat.ai/docs/features/upload_as_text) · [OCR](https://www.librechat.ai/docs/features/ocr) · [parser code](https://github.com/LibreChat-AI/LibreChat/blob/main/packages/api/src/files/documents/crud.ts)                               |
| **big-AGI**                   | The most complete **client-side** pipeline. `pdf-auto` runs text extraction first, then OCR, then page images. It treats `<160 chars/page` as likely scanned, caps fallback images at 32, dynamically imports `pdfjs-dist`, uses a web worker, reports progress, and de-hyphenates lines. Separate converters let the user force text, OCR, images, or text+images.                                | Best reference for aiui. The auto chain and the chars/page quality threshold are directly reusable; the image/OCR stages can be later phases. [Pipeline](https://github.com/enricoros/big-AGI/blob/main/src/common/attachment-drafts/attachment.pipeline.ts) · [PDF utils](https://github.com/enricoros/big-AGI/blob/main/src/common/util/pdfUtils.ts) · [docs](https://big-agi.com/docs/feature-attachments)                                   |
| **LobeChat**                  | Uses `pdfjs-dist` to put the **full text** of PDFs into the chat instead of chunking and embedding. Maintainers explicitly note that image-only PDFs are weak, but papers and ordinary documents work well. Users have reported high memory use on large files.                                                                                                                                    | Full-text upload is a valid product choice for a chat UI, but it needs caps and a scan warning. Memory is a real failure mode, not a theoretical one. [File loaders](https://deepwiki.com/lobehub/lobe-chat/5.1-file-and-document-management) · [maintainer thread](https://linux.do/t/topic/640234)                                                                                                                                            |
| **Cherry Studio**             | Local text-layer extraction with pdf.js, plus configurable structured parsers for complex PDFs (MinerU default, PaddleOCR, Doc2x, Mistral, Open MinerU). For providers that support PDFs it sends a FilePart; a compatibility middleware converts PDF FileParts to TextParts for providers that do not, using `pdf-parse` in the renderer. A recent change also removed five silent failure paths. | Two strong lessons: provider compatibility belongs in one middleware, and failures must be visible. Complex layout is an external-engine problem, not something pdf.js alone solves. [PDF text util](https://github.com/CherryHQ/cherry-studio/blob/main/src/main/utils/pdfText.ts) · [compatibility PR](https://github.com/CherryHQ/cherry-studio/pull/13641) · [docs](https://docs.cherryai.com.cn/docs/en-us/pre-basic/settings/doc-process) |
| **Jan**                       | Parses files locally in a Tauri/Rust plugin (`pdf-extract`), then chooses inline context vs embedding based on model capabilities and settings. It rejects PDFs with fewer than 50 non-whitespace characters as scanned, rather than pretending extraction succeeded.                                                                                                                              | A text-quality threshold and an explicit "this looks scanned" outcome are essential. Local processing is also compatible with a privacy-first product. [File upload](https://docs.jan.ai/desktop/file-upload) · [pipeline](https://deepwiki.com/janhq/jan/12.1-document-processing-and-chunking)                                                                                                                                                |
| **AnythingLLM**               | Distinguishes **attaching** a document (full text in the current thread) from **embedding** it (chunk + vector store). Attaching is the default for a quick question; context overflow prompts the user to embed instead.                                                                                                                                                                          | aiui should stay in the attach lane. It is worth making the limitation explicit: very large documents will hit the context window, and that is not a bug. [Docs](https://docs.anythingllm.com/chatting-with-documents/introduction)                                                                                                                                                                                                             |
| **Chatbox**                   | Local parser plus an optional vision-model OCR path. Open issues show formulas turning into garbage and image-only PDFs failing; users ask for "send it to the model directly" as a fallback.                                                                                                                                                                                                      | Text extraction is not equally good for every PDF. A native-PDF escape hatch and an honest scan warning matter more than claiming full support. [Issue](https://github.com/chatboxai/chatbox/issues/3604) · [local parser](https://github.com/chatboxai/chatbox/blob/main/src/main/knowledge-base/parsers/local-parser.ts)                                                                                                                      |
| **Firecrawl `pdf-inspector`** | Rust/WASM PDF classifier and extractor: detects text-based vs scanned vs mixed, extracts position-aware Markdown, reconstructs tables and multi-column reading order, and returns per-page `pages_needing_ocr`. The browser demo handles native-text PDFs up to 25 MB without uploading.                                                                                                           | A strong future upgrade over raw pdf.js text: better layout and a real scan/quality signal. It is newer and adds a WASM dependency, so evaluate it after the pdf.js MVP rather than blocking on it. [GitHub](https://github.com/firecrawl/pdf-inspector)                                                                                                                                                                                        |
| **Docling / Mistral OCR**     | Server/desktop document AI: layout analysis, table structure, reading order, OCR, Markdown export. Open WebUI, Cherry Studio, and LibreChat expose these as optional extraction engines.                                                                                                                                                                                                           | Good quality ceiling, but they require a backend or a cloud API. Not the default for a browser-only app; a possible optional endpoint later. [Docling](https://docling-project.github.io/docling/) · [Mistral OCR](https://docs.mistral.ai/capabilities/document_ai/basic_ocr)                                                                                                                                                                  |
| **AI SDK / Vercel**           | File parts are supported only by a few providers: Google Generative AI, Google Vertex AI, Anthropic, and OpenAI for PDFs. A PDF is sent as `{ type: "file", mediaType: "application/pdf", data }`; a data URL is the browser-friendly form.                                                                                                                                                        | The native path is real and small to implement, but it is provider-specific. Keep it behind a capability check. [AI SDK file parts](https://ai-sdk.dev/docs/foundations/prompts) · [AI Gateway PDF input](https://vercel.com/docs/ai-gateway/inputs-and-tools/file-input)                                                                                                                                                                       |

Two browser-specific lessons from production projects:

- **Safari has a pdf.js text-extraction bug.** pdf.js 5.5+ implements
  `getTextContent()` with `for await` over a `ReadableStream`; Safari up to
  26.5 does not implement `ReadableStream.prototype[Symbol.asyncIterator]`,
  so extraction throws `TypeError: undefined is not a function`. Stirling-PDF
  ships a polyfill, and the pdf.js issue suggests draining
  `streamTextContent()` with `getReader()` instead. aiui must handle this or
  PDF support will fail only on Safari. [pdf.js issue](https://github.com/mozilla/pdf.js/issues/20973) · [Stirling polyfill](https://github.com/Stirling-Tools/Stirling-PDF/blob/main/frontend/src/editor/core/utils/patchReadableStreamAsyncIterator.ts)
- **pdf.js and its worker must be the same version.** big-AGI hit
  `The API version does not match the Worker version` errors after a partial
  upgrade. aiui should import both from the same package and never hard-code a
  CDN worker URL.

Provider documentation also sets the native limits:

| Provider              | Native PDF behavior                                                                                                                        | Limits that matter                                                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Anthropic**         | PDF `document` block; each page is processed as text + image.                                                                              | 32 MB request (varies by platform), 600 pages per request, 100 pages for models with a 200k-token context. No encrypted PDFs. [Docs](https://platform.claude.com/docs/en/build-with-claude/pdf-support)      |
| **OpenAI**            | Responses API `input_file`; Chat Completions accepts **PDF only** as a file content part. Parsing includes extracted text and page images. | 50 MB per file and 50 MB combined per request; PDF parsing needs a vision-capable model. `detail` controls page-image detail in Responses. [Docs](https://developers.openai.com/api/docs/guides/file-inputs) |
| **Google Gemini**     | PDF passed inline or through the Files API; native vision reads text, charts, tables, and scans.                                           | 50 MB per file, 1,000 pages; each page is roughly 258 tokens; inline PDFs are capped around 20–50 MB depending on the surface. [Docs](https://ai.google.dev/gemini-api/docs/document-processing)             |
| **OpenAI-compatible** | Server-dependent. Most local servers do not accept file parts; some gateways do.                                                           | No reliable capability signal. Default to text; allow an explicit opt-in later.                                                                                                                              |
| **OpenCode server**   | Text only; the current custom model rejects file parts.                                                                                    | Must always use extracted text.                                                                                                                                                                              |

## 3. Architecture decision

**Recommended: extract text locally by default, then auto-promote a PDF to a
native file part only when the text layer is poor and the selected provider
supports PDFs. Always allow a per-attachment override.**

```
PDF file
   │
   ├─ classify (MIME + .pdf extension)
   │
   ├─ extract in the browser (pdf.js, lazy-loaded)
   │     ├─ good text layer ──► page-fenced text ──► inline in the prompt
   │     └─ poor text layer ──► scanned warning
   │                              ├─ provider supports PDF ──► offer/send native
   │                              └─ text-only provider ──► explain the limitation
   │
   └─ store extracted text (and original blob) in IndexedDB with the message
```

Why text-first rather than native-first:

1. It works with every protocol, including `opencode-server`, Ollama/LM Studio,
   and the long tail of OpenAI-compatible endpoints.
2. It is dramatically cheaper. Native PDFs are processed as page images plus
   text: Gemini charges roughly 258 tokens per page, and OpenAI/Anthropic can
   spend far more on dense pages. A 100-page report can consume a whole context
   window before the user asks anything.
3. It gives a preview of exactly what the model sees and lets the user remove a
   bad extraction.
4. It keeps the file local unless the user explicitly chooses otherwise.

Why still add native PDF:

- Scanned PDFs, charts, tables, figures, and complex multi-column layouts are
  exactly where text extraction loses information and native vision wins.
- Direct providers support it now, and AI SDK already maps a `file` part to the
  right wire format.
- It is the correct fallback when extraction produces little or no text.

This is deliberately between LibreChat/Cherry Studio (native when supported)
and big-AGI (text → OCR → images). aiui has no local OCR yet, so native is the
only good scan fallback on capable providers.

### Alternatives considered

| Option                                                 | Why not the default                                                                                                                                                                            |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native PDF only                                        | Fails on `opencode-server` and local servers; expensive in tokens; no preview; provider and model support varies; raw base64 increases request size by about a third. Keep as opt-in/fallback. |
| Server or Worker proxy that parses PDFs                | Breaks the "no backend, browser-only" architecture and its privacy promise. This is how Open WebUI and Cherry Studio handle complex PDFs, but it is a different product shape.                 |
| Rasterize pages and send screenshots to a vision model | Excellent for scans and layout, but token-expensive and limited to vision models. big-AGI uses it as a fallback; aiui can add it after native PDF.                                             |
| OCR in the browser (tesseract.js)                      | Large language/model payloads, slow, and uneven for non-Latin scripts. big-AGI and Cherry Studio use it, but it is a phase-3 feature, not the MVP.                                             |
| `pdf-lib`                                              | Can manipulate PDFs, not read their text.                                                                                                                                                      |
| `pdf-parse` / `unpdf`                                  | Node-oriented wrappers around pdf.js. `unpdf` still peers on `pdfjs-dist`. Direct pdf.js is the browser-native path and gives us per-page control.                                             |
| Firecrawl `pdf-inspector`                              | Better layout and scan detection, but a newer WASM dependency. Evaluate it as a phase-3 replacement for the pdf.js text extractor.                                                             |

## 4. Data model

Add PDF as a first-class attachment kind and keep the PDF-specific fields flat,
so IndexedDB's structured clone and the existing `rawMessage()` unwrapping stay
simple.

```ts
// src/lib/attachments.ts
export type AttachmentKind = "image" | "text" | "pdf";

// src/lib/types.ts
export interface Attachment {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  kind: "image" | "text" | "pdf";

  /** Images always; PDFs keep the original for native sending/preview. */
  blob?: Blob;

  /** Text files, and the extracted text of a PDF. */
  text?: string;

  /** PDF only. */
  pageCount?: number;
  /** Pages with little or no text layer, e.g. scans. */
  emptyPages?: number[];
  /** "text" = inlined extraction, "native" = send the original file part. */
  pdfMode?: "text" | "native";
  /** Extraction stopped at the page or character cap. */
  truncated?: boolean;
}
```

Transient composer state (`extracting`, `ready`, `error`, progress) should not
be part of persisted sent messages. Use a local wrapper in `Composer.vue`:

```ts
type PendingAttachment = Attachment & {
  status: "extracting" | "ready" | "error";
  progress?: { page: number; total: number };
  error?: string;
};
```

Compatibility notes:

- No IndexedDB version bump is needed: no index changes, and the new fields are
  optional. Old messages load unchanged.
- `db.rawMessage()` already unwraps each attachment with `toRaw()`. Add an
  explicit copy for `emptyPages` (an array) to avoid handing a reactive child
  to IndexedDB:
  `emptyPages: a.emptyPages ? [...a.emptyPages] : undefined`.
- `SettingsView.vue`'s export currently keeps only `kind === "text"` and strips
  blobs. Update it to keep `text` and `pdf`, strip `blob`, and state in the
  export message that PDF originals were not included. `export.ts` should list
  PDFs alongside text attachments, e.g. `paper.pdf (12 pages)`.

## 5. Extraction module — `src/lib/pdf.ts` (new)

Public surface:

```ts
export interface PdfPageText {
  number: number;
  text: string;
}

export interface PdfExtraction {
  pageCount: number;
  pages: PdfPageText[];
  /** Normalized, page-fenced text ready for the prompt. */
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

export class PdfExtractionError extends Error {
  code: "not-pdf" | "password" | "corrupt" | "too-large" | "timeout" | "aborted";
}

export function extractPdfText(file: Blob, options?: ExtractPdfOptions): Promise<PdfExtraction>;
```

Implementation requirements:

1. **Lazy-load pdf.js** so the initial chat bundle is unchanged:
   ```ts
   const [{ getDocument, GlobalWorkerOptions }, { default: workerUrl }] = await Promise.all([
     import("pdfjs-dist/legacy/build/pdf.mjs"),
     import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
   ]);
   GlobalWorkerOptions.workerSrc = workerUrl;
   ```
   Import both from the same installed version; a mismatched worker is a real
   production failure mode. Pin `pdfjs-dist` to the verified major (currently
   6.x). The legacy build bundles the core-js polyfills older WebKit needs for
   `Map.prototype.getOrInsertComputed`; our reader-based text path avoids its
   remaining `for await` use.
2. **Sniff the magic bytes.** Read the first bytes and require `%PDF-`; reject a
   file that only claims to be a PDF by MIME or extension. Do not trust a
   renamed file.
3. **Open defensively:**
   ```ts
   const doc = await getDocument({
     data: new Uint8Array(await file.arrayBuffer()),
     // Older pdf.js versions expose isEvalSupported; v6 removed the option.
     disableFontFace: true, // no font injection into the page
     useSystemFonts: false, // no system-font probing
     stopAtErrors: false, // allow partial extraction of damaged files
   }).promise;
   ```
   The parser runs in pdf.js's own worker, so a malformed file does not run on
   the main thread.
4. **Handle Safari explicitly.** pdf.js 5.5+ hangs text extraction on
   `ReadableStream` async iteration. Two workable approaches:
   - install the small `ReadableStream.prototype[Symbol.asyncIterator]` polyfill
     before calling pdf.js (the Stirling-PDF approach); or
   - avoid `page.getTextContent()` and aggregate chunks yourself through
     `page.streamTextContent().getReader()`.

   Prefer the reader-based helper because it does not mutate a global, but keep
   the polyfill as a fallback for pdf.js internals. Test in real Safari, not
   only Playwright WebKit. Older WebKit may also lack
   `Map.prototype.getOrInsertComputed`; the `pdfjs-dist/legacy/build` entry
   exists for that case.

5. **Extract per page, sequentially.** For each `doc.getPage(n)`, read the text
   content, reconstruct lines from text items (`hasEOL`, baseline from
   `transform[5]`, x from `transform[4]`), and yield between pages. Do not
   render canvases: text extraction is enough, and rendering is the expensive
   path that OCR and image fallback need.
6. **Measure quality.** Record `avgCharsPerPage` and pages with fewer than a
   small threshold of non-space characters. big-AGI uses 160 chars/page as the
   boundary between "text document" and "likely scanned"; that is a better
   signal than a binary "extraction returned something" check.
7. **Normalize once.** Strip NUL/control characters except `\n` and `\t`,
   normalize CRLF, trim trailing spaces, collapse 3+ blank lines to 2, and
   conservatively join hyphenated line breaks (`word-\n` followed by a lowercase
   word), as big-AGI does. Keep this as a pure, unit-tested helper.
8. **Enforce limits and cancellation.** Check `signal` before opening, before
   each page, and after each page. Cap pages and characters at a page boundary;
   set `truncated` and add a warning rather than cutting mid-word. Destroy the
   document in a `finally` block and release the `Uint8Array`.
9. **Style the output for the model**, not for a human:
   ```
   <file name="paper.pdf" type="pdf" pages="12">
   --- page 1 ---
   ...
   --- page 2 ---
   ...
   </file>
   ```
   The page markers let the model cite pages and let us show which pages were
   truncated. Escape `"` in the filename attribute.

Recommended defaults (tune after testing real files):

| Limit                  | Value               | Why                                                                                                                        |
| ---------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `MAX_PDF_BYTES`        | 20–25 MB            | Browser memory and provider request limits. LibreChat uses 15 MB for its text parser; Firecrawl's browser demo uses 25 MB. |
| `MAX_PDF_PAGES`        | 200                 | Covers long reports; avoids a 1000-page book freezing a tab.                                                               |
| `MAX_PDF_TEXT_CHARS`   | 400,000             | About 100k tokens, roughly a large context window. LibreChat truncates at 100k tokens.                                     |
| `PDF_TIMEOUT_MS`       | 90s total, 10s/page | Prevents a hung worker; matches the discipline in browser OCR pipelines.                                                   |
| Extraction concurrency | 1                   | Multiple selected PDFs queue rather than spiking memory.                                                                   |
| Scan threshold         | `<160 chars/page`   | big-AGI's heuristic; use it to warn and to suggest native PDF.                                                             |

Truncation must be visible in both the composer ("Read 120 of 400 pages") and
the prompt (`[PDF truncated after page 120]`). Never silently drop content.

## 6. Composer and message UI

### `src/components/chat/Composer.vue`

- `classifyAttachment` returns `"pdf"` before the generic `application/`
  branch.
- On add, immediately push a placeholder card and start extraction:
  - card shows a file icon, name, size, and `Reading page 4/12…`;
  - remove aborts the extraction (`AbortController` per attachment);
  - `onUnmounted` aborts all in-flight extractions;
  - a failed card shows a short reason and lets the user remove or retry.
- `canSend` must also require every PDF to be `ready`; `submit()` should guard
  again so a keyboard send can't race the last page.
- A ready card shows `12 pages` and a quality badge: `text`, `scanned`, or
  `mixed`. If extraction is poor and the selected provider supports native PDF,
  offer **Send original PDF**; otherwise explain that the PDF has no text layer
  and suggest a vision provider or pasting text.
- Add a per-attachment toggle between **Extracted text** and **Original PDF**
  when the provider supports native input. Hide it for `opencode-server` and
  default it off for `openai-compatible`.
- Keep the current unfiltered file picker unless mobile testing shows PDFs are
  hard to select; then add `application/pdf` to `accept`. Do not narrow it to
  `application/pdf` only, because extensionless text files still work today.

### `src/components/chat/MessageItem.vue`

- Render PDF attachments as a chip next to text attachments:
  `paper.pdf · 12 pages · 1.2 MB`.
- Do not render an empty user bubble when the message has no text and is only
  an attachment. Today `message.content` is always rendered; a PDF-only turn
  would show an empty pill.
- Optional (phase 2): a "View extracted text" dialog using the existing
  `Dialog.vue`, so the user can verify what was sent. This is also the natural
  place to show "page 7 has no text layer".

### `src/lib/chat-engine.ts`

Two changes are required beyond adding PDF text:

1. **Do not drop attachment-only messages.** The current filter is:
   ```ts
   const usable = messages.filter((m) => !m.error && m.content.trim().length > 0);
   ```
   A user who sends only a PDF has empty `content`, so the entire message —
   including its attachment — would be filtered out. This is also a latent bug
   for text-file-only messages. Change it to keep messages with usable
   attachments:
   ```ts
   const hasContent =
     m.content.trim().length > 0 ||
     m.attachments.some((a) => a.kind === "pdf" || (a.kind === "text" && a.text));
   const usable = messages.filter((m) => !m.error && hasContent);
   ```
2. **Assemble PDF text with the existing file fences.** For each PDF in
   `pdfMode: "text"`, append its fenced extraction to the user body alongside
   text attachments, then the typed prompt. For `pdfMode: "native"`, emit a
   file part:
   ```ts
   {
     type: "file",
     data: await blobToBytes(attachment.blob),
     mediaType: "application/pdf",
     filename: attachment.name,
   }
   ```
   Keep the text parts after file parts. Do not send both extraction and the
   original for the same PDF: that doubles cost for no benefit.

### Title and empty prompts

`send()` in `src/stores/chats.ts` currently derives a title only from text.
When the first message is PDF-only, fall back to the first attachment's name
(without extension) so the chat isn't called "New chat" forever.

## 7. Provider capability and native PDF

Add a small capability check rather than scattering protocol conditions:

```ts
// src/lib/providers/capabilities.ts (new)
export function supportsNativePdf(protocol: Protocol): boolean {
  return protocol === "openai" || protocol === "anthropic" || protocol === "google";
}
```

These are exactly the AI SDK providers that support PDF file parts today. The
installed AI SDK also confirms the mapping: `@ai-sdk/openai` maps PDF parts to
`file` / `input_file`, `@ai-sdk/anthropic` maps them to `document` blocks and
adds the PDF beta, and `@ai-sdk/google` accepts `application/pdf` inline data.

- `opencode-server`: false. Its custom model already rejects file parts; gate
  the UI so the user never selects a mode that will throw.
- `openai-compatible`: false by default. Some servers accept PDFs, but there is
  no reliable capability signal. A future `features.pdf` flag on
  `ProviderConfig` can opt in per provider.
- Direct providers: true, but verify model-level support. A model can reject a
  PDF even when the protocol supports it; surface the provider error and
  suggest switching to text extraction.

Native is opt-in / auto-fallback, not the default. The auto rule:

```
if provider does not support native PDF: use extracted text
else if extracted text is healthy (>= 160 chars/page): use extracted text
else: use native PDF
```

The user can always override the result. Auto-selecting native when a scan is
detected is defensible; silently switching on a healthy text PDF is not,
because it multiplies token cost.

Native limits to enforce before sending (verified against provider docs in
§2):

| Protocol            | Native support                                         | Practical limit                                        |
| ------------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| `anthropic`         | `document` block, beta added automatically             | 32 MB request, 600 pages (100 for 200k-context models) |
| `google`            | inline `application/pdf` data                          | 50 MB, 1,000 pages; ~258 tokens/page                   |
| `openai`            | Responses `input_file`; Chat Completions PDF file part | 50 MB per file / 50 MB combined; vision model required |
| `openai-compatible` | server-dependent                                       | off by default                                         |
| `opencode-server`   | none                                                   | text extraction only                                   |

Because these are request bodies built in the browser, a 20 MB PDF becomes a
~27 MB base64 payload. Cap native sending at the lower of the provider limit
and a local 20 MB convenience cap, and show the actual reason when refusing.
Also check page count: Anthropic's 100-page limit for 200k-context models is
easy to hit with a report that looked small in bytes.

## 8. Tokens, context, and truncation

- Add `estimateTokens(text)` to `src/lib/usage.ts` (`Math.ceil(chars / 4)`) for
  pre-send estimates only. Provider-reported usage remains the source of truth
  in the footer and context meter.
- Native PDF can be 5–20x more expensive than extracted text:
  - Gemini: ~258 tokens per page.
  - OpenAI: extracted text plus a page image, with `detail` controlling image
    detail; dense pages can approach ~1.5k tokens per page.
  - Anthropic: each page is text plus an image; dense pages consume context
    quickly.
- The composer should show a subtle note when attachments are large:
  `paper.pdf ≈ 28k tokens`. If `settings.contextWindow > 0` and the estimated
  attachment size is a large fraction of it, warn before sending rather than
  letting the provider truncate silently.
- Do not include PDF attachment chips in the chat-level context meter; the
  meter is based on the last request's provider usage, which already includes
  the extracted text or native pages.
- Phase 2: page-range selection (`pages 1–20`) is the clean fix for oversized
  documents. Until then, the caps in §5 make the behavior predictable.

## 9. Storage, export, and offline

- Store the extracted text with the message; store the original blob as well so
  native mode and a future preview work after reload. PDFs are capped, and
  IndexedDB already stores image blobs, so this is consistent with the current
  model. If quota becomes a problem, a later optimization is to store the blob
  only when `pdfMode === "native"` or extraction found no text.
- `SettingsView.vue` export: include PDF `text` (plain text, useful for backup)
  but not the blob. Update the status message from "Images were not included"
  to "Images and PDF originals were not included; extracted PDF text was."
  Watch export size; this is the one place where a large PDF can produce a
  large JSON file.
- Markdown export lists PDF names and page counts, not contents.
- PWA: the dynamic pdf.js chunk and worker must be precached for offline
  extraction. The service-worker plugin in `vite.config.ts` reads
  `.vite/manifest.json` and adds `entry.file`, `entry.css`, and
  `entry.assets` for every manifest entry. Verify after the first build that
  both the pdf.js chunk and `pdf.worker.min.mjs` appear in `PRECACHE` in
  `dist/sw.js`. If they don't, extend the plugin to follow `dynamicImports`
  and/or explicitly include the worker asset.
- Measure the precache size. If pdf.js + worker makes the install payload
  unreasonably large, switch those two assets to cache-on-first-use in
  `public/sw.js` and document that PDF extraction needs one online load after
  install. Do not make the initial JS bundle import pdf.js.

## 10. Security and privacy

- On pdf.js versions that expose `isEvalSupported`, set it to `false`; it
  neutralizes the CVE-2024-4367 class of malicious font/Matrix evaluation.
  pdf.js 6 removed the option after removing that eval path, so there is
  nothing to set there.
- `disableFontFace: true` and `useSystemFonts: false` keep an untrusted PDF from
  injecting fonts into the page or probing local fonts.
- Extraction runs in pdf.js's worker; parsing should never block the UI or run
  in the app's main realm.
- Extracted text is plain text, sent as a text part and rendered by the
  existing `html: false` Markdown pipeline. Never inject it as HTML.
- Keep document text inside `<file>` fences. It is untrusted user data; the app
  has no tool calls that could be triggered by it. Do not log extracted text,
  and do not include page text in error messages.
- Sniff `%PDF-`; do not trust a `.pdf` extension or `application/pdf` MIME.
- No remote CMap/standard-font URLs are configured in the MVP, so extraction
  cannot make surprise network requests. If CJK/Devanagari support needs
  CMaps later, bundle them locally rather than fetching a CDN at runtime.
- A PDF is read locally by default. Native mode sends the original file to the
  provider; make that explicit in the per-attachment control, not buried in a
  setting.

## 11. Failure and edge cases

| Case                        | Behavior                                                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Text-layer PDF              | Extract, show page count and quality badge, inline page-fenced text.                                                                                                                       |
| Scanned / image-only PDF    | Mark `emptyPages`, show a scan warning. Offer native PDF if supported; otherwise explain and offer text paste. Do not send an empty `<file>`.                                              |
| Mixed PDF                   | Keep extracted pages, mark textless pages, offer native for the whole document or page range later.                                                                                        |
| Password-protected          | `PdfExtractionError("password")`; message: "This PDF is password-protected. Unlock it in a PDF reader and try again." Phase 2 can add a password prompt and retry.                         |
| Corrupt / not a PDF         | Magic-byte or parse failure; friendly message, never mojibake.                                                                                                                             |
| Huge file/pages             | Refuse or extract to the cap, mark truncated, state the numbers.                                                                                                                           |
| Remove during extraction    | Abort, discard partial state, no toast.                                                                                                                                                    |
| Safari                      | Reader-based extraction/polyfill; test on real Safari. A generic "could not read PDF" error is not acceptable when the cause is an unsupported browser API.                                |
| Worker version mismatch     | Import pdf.js and worker from one package version; show a clear error rather than a broken attach.                                                                                         |
| Provider rejects native PDF | Surface the provider error; suggest switching the attachment to text mode. LibreChat had a bug where an unsupported native PDF kept breaking later messages, so fallback must be reliable. |
| `opencode-server` selected  | Native mode is hidden/disabled; text extraction always used.                                                                                                                               |
| Multiple PDFs               | Queue sequentially, fence each separately, keep per-file page markers.                                                                                                                     |
| PDF-only message            | Kept by `buildModelMessages`; no empty bubble; title from filename.                                                                                                                        |

## 12. Test plan

Unit tests (extend `src/lib/lib.test.ts` or add `src/lib/pdf.test.ts`):

- `classifyAttachment` accepts `application/pdf` and `.pdf` with a missing
  MIME, and no longer returns `"unsupported"` for PDFs.
- `unsupportedAttachmentReason` no longer talks about PDFs.
- Text normalization: CRLF, control characters, blank-line collapse, page
  fences, filename escaping, conservative dehyphenation.
- Budget/truncation: page cap, character cap, page-boundary truncation, the
  `[truncated]` marker, `emptyPages`, and `avgCharsPerPage`.
- Auto-routing: healthy text → text mode; poor text + native-capable provider →
  native mode; poor text + text-only provider → text mode with warning.
- `buildModelMessages`:
  - a PDF-only message is not dropped;
  - extracted text is fenced with page markers;
  - a native PDF becomes a `file` part with `mediaType: "application/pdf"`;
  - opencode-server / unsupported protocol never receives a file part;
  - text and native modes do not both include the same PDF.
- `db.rawMessage`-style round trip: attachments with `emptyPages` and a Blob
  survive structured clone without a `DataCloneError`.
- `estimateTokens` sanity.

Extraction integration tests with tiny committed fixtures:

- `text-2page.pdf` — two pages, known sentences, page count.
- `scan-1page.pdf` — image-only, `emptyPages` includes page 1, low
  `avgCharsPerPage`.
- `mixed.pdf` — one text page, one image page.
- `encrypted.pdf` — password error code.
- `corrupt.pdf` — corrupt/not-pdf error code.
- `many-pages.pdf` — generated or committed, verifies truncation and progress.
- A two-column paper and a table-heavy invoice for manual quality checks
  (golden text not required until layout work).

Browser and build checks:

- Real Safari (not only Playwright WebKit): attach and extract a text PDF. Verify
  the `ReadableStream` path or polyfill.
- `dist/.vite/manifest.json` contains the pdf.js chunk and worker; `sw.js`
  precaches both; the pdf.js and worker versions match.
- Main entry chunk is unchanged in size; PDF code loads only on first attach.
- Offline after one load: attach and extract a PDF with devtools offline.
- No console exceptions, no leaked workers/object URLs after removing a PDF or
  leaving the chat.
- Manual provider smoke test: text extraction with `opencode-server`; native PDF
  with Anthropic/Google/OpenAI on a two-page fixture; native rejection on an
  unsupported custom endpoint falls back to text.
- Large-file memory check: a 100–200 page PDF does not freeze the tab or leave
  workers running.

## 13. Delivery phases

### Phase 0 — Spike (0.5–1 day)

- Add `pdfjs-dist`; extract text from a real paper and a scanned page.
- Prove Vite handles the worker (`?url`), the manifest precaches it, and the
  main bundle stays clean.
- Prove Safari extraction (reader-based and/or polyfill).
- Prove native `file` parts with one direct provider and confirm the
  `opencode-server` rejection path is unreachable from the UI.

Exit: a working text extraction snippet, Safari notes, and measured
bundle/precache sizes.

### Phase 1 — Text-extraction MVP (2–3 days)

- `src/lib/pdf.ts`, attachment types, classifier.
- Composer placeholder/progress/error/cancel, send gating.
- `buildModelMessages` PDF inlining and the attachment-only fix.
- PDF chip, empty-bubble fix, filename title fallback.
- Caps, truncation, scan warning, error copy, tests, README section.

Exit: a text PDF can be attached, read, sent, reloaded, and regenerated with
every supported provider; scans fail clearly.

### Phase 2 — Auto-routing and native mode (1–2 days)

- Quality threshold and auto text/native policy.
- Per-attachment "Original PDF" toggle for capable protocols.
- Page-range selection and a token estimate warning.
- Password prompt and retry.
- "View extracted text" dialog.
- Export/import and storage refinements.

Exit: scans work on vision providers without leaving the app; large documents
are controllable.

### Phase 3 — Optional quality work

- OCR for scanned PDFs (lazy `tesseract.js` worker) or a per-page OCR service,
  following big-AGI's text → OCR → images chain.
- Evaluate Firecrawl `pdf-inspector` (WASM) for layout, tables, and per-page
  scan classification.
- Optional Docling/Mistral OCR integration if a backend or user-supplied
  endpoint becomes acceptable.
- Hash-based dedupe/caching of extracted PDFs across chats.
- Index extracted text in search results.

## 14. File-by-file checklist

- `package.json` / `pnpm-lock.yaml` — add `pdfjs-dist`.
- `src/lib/attachments.ts` — `"pdf"` kind, MIME/extension detection, reason copy.
- `src/lib/pdf.ts` — new extraction module, limits, errors, normalization,
  Safari-safe text reading.
- `src/lib/types.ts` — attachment fields.
- `src/lib/chat-engine.ts` — PDF inlining, attachment-only filter, native file part.
- `src/lib/providers/capabilities.ts` — native PDF capability check.
- `src/lib/db.ts` — explicit unwrap for PDF arrays.
- `src/lib/usage.ts` — `estimateTokens`.
- `src/lib/export.ts` — list PDFs in Markdown exports.
- `src/components/chat/Composer.vue` — PDF ingestion, progress, cancel, mode
  toggle, gating.
- `src/components/chat/MessageItem.vue` — PDF chip, empty-bubble fix.
- `src/views/SettingsView.vue` — export/import handling and copy.
- `src/stores/chats.ts` — PDF-only title fallback.
- `vite.config.ts` / `public/sw.js` — verify or extend precache for pdf.js assets.
- `src/lib/pdf.test.ts` / `src/lib/lib.test.ts` — tests and fixtures.
- `README.md` — PDF section, limits, privacy/offline notes.

## 15. Acceptance criteria

- A text-layer PDF is read entirely in the browser, shows page count and quality,
  and the model can answer questions about its content on every provider,
  including `opencode-server`.
- A scanned PDF never sends empty text as if it succeeded; the user gets a
  clear next step, and capable providers can receive the original.
- A password-protected or corrupt PDF produces a specific, non-technical error.
- Safari can extract text; the pdf.js `ReadableStream` issue does not surface as
  a generic failure.
- Attaching a PDF does not increase the initial JS bundle; the first PDF loads
  the extractor lazily.
- Removing a PDF mid-extraction aborts cleanly; leaving the chat/unmounting
  aborts all work.
- Reloading a chat preserves the PDF chip and extracted text; regenerate and
  fallback retries still include the document.
- PDF-only messages are kept, titled from the filename, and render without an
  empty bubble.
- Large PDFs are capped and the truncation is visible in both UI and prompt.
- Native PDF mode is unavailable on text-only providers, available only as an
  explicit/auto choice on capable ones, and falling back to text never breaks
  later messages.
- `vp check`, `vp test`, and `vp run build` pass; the built PWA can extract a
  PDF offline after the assets are cached.

## 16. Open questions

1. Default policy: text-first with scan-based native fallback (recommended), or
   native-first for capable providers like LibreChat/Cherry Studio? Text-first
   is cheaper and more universal; native-first is higher quality on complex
   documents.
2. Store PDF originals in IndexedDB, or only extracted text? Recommendation:
   store both, capped, for native mode and future preview; revisit if quota
   complaints appear.
3. Is 200 pages / 400k chars the right cap? Recommendation: start there and
   tune against real research papers and reports.
4. Are scanned PDFs common enough to justify in-browser OCR, or is native PDF
   enough? Recommendation: native fallback first, OCR in phase 3.
5. Do we need Devanagari/CJK coverage in the first release? Embedded fonts
   usually extract; add a Hindi fixture to phase 1 and bundle CMaps only if it
   fails.
6. Should extracted PDF text be searchable in chat search? Recommendation:
   phase 3, since it changes the search index and result snippets.
7. Should complex-layout PDFs go through Firecrawl `pdf-inspector`/Docling
   instead of pdf.js? Recommendation: evaluate after the MVP using the same
   fixture corpus.

## 17. References

Accessed December 2026.

**Chat products**

- Open WebUI — document extraction: https://docs.openwebui.com/features/chat-conversations/rag/document-extraction
- Open WebUI — native PDF input commit: https://github.com/open-webui/open-webui/commit/cda172dabab1f292caf7905d972ab751d7c6b7d1
- Open WebUI — Safari temp-chat extraction bug: https://github.com/open-webui/open-webui/issues/25151
- LibreChat — upload as text: https://www.librechat.ai/docs/features/upload_as_text
- LibreChat — OCR: https://www.librechat.ai/docs/features/ocr
- LibreChat — built-in PDF parser: https://github.com/LibreChat-AI/LibreChat/blob/main/packages/api/src/files/documents/crud.ts
- big-AGI — attachment pipeline: https://github.com/enricoros/big-AGI/blob/main/src/common/attachment-drafts/attachment.pipeline.ts
- big-AGI — pdfUtils: https://github.com/enricoros/big-AGI/blob/main/src/common/util/pdfUtils.ts
- big-AGI — attachments docs: https://big-agi.com/docs/feature-attachments
- LobeChat — file/document management: https://deepwiki.com/lobehub/lobe-chat/5.1-file-and-document-management
- LobeChat — full-text PDF discussion: https://linux.do/t/topic/640234
- Cherry Studio — pdfText utility: https://github.com/CherryHQ/cherry-studio/blob/main/src/main/utils/pdfText.ts
- Cherry Studio — provider PDF compatibility PR: https://github.com/CherryHQ/cherry-studio/pull/13641
- Cherry Studio — document processing docs: https://docs.cherryai.com.cn/docs/en-us/pre-basic/settings/doc-process
- Jan — file upload: https://docs.jan.ai/desktop/file-upload
- Jan — document processing/chunking: https://deepwiki.com/janhq/jan/12.1-document-processing-and-chunking
- AnythingLLM — documents in chat: https://docs.anythingllm.com/chatting-with-documents/introduction
- Chatbox — formula/image PDF issue: https://github.com/chatboxai/chatbox/issues/3604
- Chatbox — local parser: https://github.com/chatboxai/chatbox/blob/main/src/main/knowledge-base/parsers/local-parser.ts

**Extraction engines**

- Firecrawl `pdf-inspector`: https://github.com/firecrawl/pdf-inspector
- Firecrawl Fire-PDF announcement: https://www.firecrawl.dev/blog/fire-pdf-launch
- Docling: https://docling-project.github.io/docling/
- Mistral OCR: https://docs.mistral.ai/capabilities/document_ai/basic_ocr

**Provider and SDK docs**

- AI SDK — file parts: https://ai-sdk.dev/docs/foundations/prompts
- AI SDK — file uploads: https://ai-sdk.dev/docs/ai-sdk-core/file-uploads
- AI Gateway — PDF input: https://vercel.com/docs/ai-gateway/inputs-and-tools/file-input
- OpenAI — file inputs: https://developers.openai.com/api/docs/guides/file-inputs
- Anthropic — PDF support: https://platform.claude.com/docs/en/build-with-claude/pdf-support
- Gemini — document understanding: https://ai.google.dev/gemini-api/docs/document-processing

**Browser/pdf.js**

- pdf.js — Safari `ReadableStream` issue: https://github.com/mozilla/pdf.js/issues/20973
- pdf.js — duplicate Safari issue: https://github.com/mozilla/pdf.js/issues/21924
- Stirling-PDF — `ReadableStream` polyfill: https://github.com/Stirling-Tools/Stirling-PDF/blob/main/frontend/src/editor/core/utils/patchReadableStreamAsyncIterator.ts
