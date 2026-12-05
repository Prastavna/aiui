# aiui

A minimal, client-only AI chat UI. You bring your own provider base URL and API
key; everything is stored in your browser and requests go straight from the page
to the provider. There is no backend.

## Showcase

[![aiui on desktop and mobile](docs/screenshots/showcase.png)](docs/screenshots/showcase.png)

## Running it

```bash
vp install
vp dev        # dev server
vp check      # format, lint, type check
vp test       # unit tests
vp run build  # production build to dist/
```

The build is a static bundle using hash routing, so `dist/` can be served from
any static host or opened directly.

## Everyday use

- **Keyboard.** `Cmd/Ctrl+K` opens the command palette — jump to a chat, start
  a new one, open settings, switch the theme, or export the open chat.
  `Cmd/Ctrl+Shift+O` starts a new chat and `Cmd/Ctrl+F` finds text in the open
  conversation. `Enter` sends and `Shift+Enter` adds a line (invert that in
  Settings → Appearance).
- **Drafts** are kept per chat, including the not-yet-sent chat, so switching
  conversations or reloading does not lose what you typed.
- **Regenerate keeps the old answer.** Each assistant turn can hold several
  variants; use the ‹ n/m › control under a reply to switch. Switching a
  variant removes later messages, since they answered a different reply, and
  offers Undo.
- **Continue** extends a reply that stopped early (max tokens, or just a short
  answer) without creating a separate message.
- **Usage.** Replies show input/output token counts, plus a cost estimate when
  the provider has prices set. Chat settings shows a context-budget meter when
  you enter the model's context size.
- **Pin** important chats from the sidebar menu; they group at the top. The
  same menu exports one chat as Markdown.
- **Prompts** saved in Settings → Prompts are available from the bookmark
  button in the composer, which inserts one at the caret.
- **Settings** are searchable. Advanced holds storage cleanup, diagnostics, raw
  settings JSON, and experimental rendering options, while Changelog tracks what
  changed since you last opened it.
- **Fallback model.** Set one in Settings → Defaults; a rate limit, timeout,
  overload, or network failure before any text is retried once with it.

## PDFs

Attach a PDF the same way as an image or text file. The text layer is read in
the browser with pdf.js, so the file is not uploaded anywhere just to inspect
it. The reply can then use the document on every provider, including the
text-only local OpenCode server.

- Text-layer PDFs are inlined into the prompt with page markers.
- Scanned or image-only PDFs are flagged. On OpenAI, Anthropic, and Google you
  can switch that attachment to **Send original PDF** so the provider can read
  the pages visually. The switch is hidden for text-only providers.
- PDFs are capped at 20 MB, 200 pages, and about 400,000 characters read per
  file. Truncation is shown in the attachment card and in the prompt.
- Password-protected and damaged PDFs fail with a specific message rather than
  being decoded as mojibake.
- The original file and extracted text are stored locally with the message.
  Exports omit PDF blobs but keep the extracted text.

pdf.js is loaded lazily, so the initial app bundle does not include it. The
worker and extractor chunk are precached by the PWA for offline use.

## Installable app (PWA)

A production build is installable from any HTTPS host (or `localhost` via
`vp preview`). The build emits a web app manifest, PNG/SVG icons, and a service
worker that precaches the app shell and every hashed asset. Offline, the
interface and local history still work; provider requests still need the network.

- `public/manifest.json` — app name, colours, icons, New chat/Settings shortcuts,
  and a Web Share Target that turns text shared from another app into an
  unsent draft.
- `public/sw.js` — cache-first static assets, network-first navigation, and an
  offline fallback to the cached shell.
- `vite.config.ts` — stamps the service worker with Vite's asset manifest and a
  content-derived cache version. Public-file changes also produce a new worker.
- `src/lib/pwa.ts` — registers the worker in production only. A newly installed
  worker waits; the app shows a “new version available” toast instead of
  interrupting an open conversation.

Dev deliberately does not register the worker, so HMR is never served from a
stale cache. Use `vp run build` plus `vp preview` to exercise the PWA locally.

## Voice input

The microphone button in the composer dictates into the message box using the
browser's Web Speech API. There is no extra setup and no API key: the browser
handles recognition and returns text, so no audio passes through this app's
code. Chrome, Edge and Safari support it; Firefox doesn't expose the API, so
the button stays hidden there.

Recognition needs a secure context — `localhost`, `vp preview`, or an HTTPS
deployment — so it won't appear on a plain-HTTP LAN address. Audio is processed
by the browser vendor's speech service, which is worth knowing before dictating
anything sensitive. Tap the mic to start and tap again to stop; it keeps
listening across pauses. Interim text shows under the input, and finished
phrases are inserted at the caret.

## Providers

Every provider funnels through one of five wire protocols, chosen per provider
in settings:

| Protocol            | Built on                    | Covers                                     |
| ------------------- | --------------------------- | ------------------------------------------ |
| `openai`            | `@ai-sdk/openai`            | OpenAI                                     |
| `anthropic`         | `@ai-sdk/anthropic`         | Anthropic                                  |
| `google`            | `@ai-sdk/google`            | Google Gemini                              |
| `openai-compatible` | `@ai-sdk/openai-compatible` | everything else with a `/chat/completions` |
| `opencode-server`   | local OpenCode HttpApi      | the OpenCode server on this machine        |

Presets ship for OpenAI, Anthropic, Google, OpenCode server (local), OpenCode
Models, OpenCode Go, OpenRouter, Groq, DeepSeek, Mistral, xAI, Together, Fireworks,
Cerebras, Perplexity, Nebius, Hyperbolic, Novita, Ollama, LM Studio, llama.cpp,
and vLLM. Anything not listed works through **Custom (OpenAI-compatible)** by
pasting a base URL.

Adding a preset for an existing protocol means one entry in
`src/lib/providers/presets.ts`. A new protocol also needs a branch in `resolve.ts`.

## CORS is the real constraint

Calling provider APIs directly from a browser is not the same as calling them
from a server. The provider must send permissive CORS headers or the browser
blocks the request before it leaves the page.

- **OpenAI, Anthropic, Google, OpenRouter, Groq** work directly. Anthropic
  requires the `anthropic-dangerous-direct-browser-access` header, which this app
  sets automatically.
- **Local runtimes** need to be told to accept browser origins — for example
  `OLLAMA_ORIGINS="*"` for Ollama, or `--allowed-origins` for vLLM.
- **Some providers block browser origins entirely.** They cannot be used without
  a proxy, and no client-side change will fix it. OpenCode Models and OpenCode Go
  are both in this group: their hosted APIs answer CORS preflights with a 404.
  Use the **OpenCode server (local)** preset instead if OpenCode runs on the
  same machine.

Each provider has a **Test** button in settings that performs a real one-token
request, so you find out which category a provider falls into before you start a
conversation rather than mid-message.

## OpenCode through the local server

If OpenCode is running on your machine, the **OpenCode server (local)** preset
keeps the app browser-only: the page calls `http://127.0.0.1:49374`, and
OpenCode makes the upstream request with your OpenCode Go or OpenCode Models
credentials.

1. Get the server address with `opencode service status`.
2. Use the password from `opencode service get password` as the provider key.
3. Localhost origins are allowed automatically. For a deployed origin, run
   `opencode service set cors https://your-origin` and restart the service.

Models are namespaced as `providerID/modelID` (for example
`opencode-go/glm-5.3`), so one provider covers every model the local server has
configured. The local generate endpoint returns the whole reply at once, so
this provider does not stream token by token, and it accepts text only.

## About API key storage

Keys are stored in `localStorage` in plain text. Any script running on this
origin — including a malicious browser extension — can read them. That is a
property of storing credentials in a browser, not something this app works
around.

Use keys that are scoped, spend-limited, and easy to revoke. Don't use this on a
shared machine. Exports omit keys unless you explicitly opt in.

## Layout

```
CHANGELOG.md              curated release notes, rendered in Settings → Changelog
src/
  lib/
    types.ts              shared domain types
    db.ts                 IndexedDB: chats, messages, attachment blobs, search
    storage.ts            localStorage: settings and provider configs
    drafts.ts             per-chat composer drafts in localStorage
    attachments.ts        classify a file as image, text, PDF or unsupported
    pdf.ts                client-side PDF text extraction and quality checks
    export.ts             one chat → Markdown, safe filenames, downloads
    share.ts              Web Share Target query parsing
    usage.ts              token formatting, cost estimates, context totals
    palette.ts            shared command-palette open state
    speech.ts             browser dictation (Web Speech API) wrapper
    chat-engine.ts        message → AI SDK conversion, streaming
    changelog.ts          parses CHANGELOG.md for the settings page
    app-info.ts           injected version, commit, and build time
    markdown.ts           markdown-it + Shiki, sanitized rendering
    providers/
      presets.ts          the provider registry
      capabilities.ts     protocol features such as native PDF input
      resolve.ts          config → AI SDK model, discovery, errors, fallback
  stores/                 Pinia: providers, chats, settings
  components/
    CommandPalette.vue    Cmd/Ctrl+K launcher for chats and actions
    ui/                   shadcn-vue primitives on reka-ui
    chat/                 composer, message list, model picker, params
    settings/             provider cards, advanced, and changelog panels
  views/                  ChatView, SettingsView
```

## Notes

- Chats, messages, and image attachments live in IndexedDB; settings and
  provider configs live in `localStorage` so they load synchronously at boot.
- Markdown is rendered with `html: false`, so model output can never inject
  markup.
- Shiki uses the JavaScript regex engine and a fixed set of ~20 grammars, which
  keeps Oniguruma's WASM payload out of the bundle. The language list is in
  `src/lib/markdown.ts`.
- Regenerated replies keep their variants on the assistant message; the active
  variant is mirrored onto the message's own fields so every read path stays
  simple.
- Token counts come from provider usage metadata. Cost is only an estimate and
  appears when a provider has prices configured.
- Exports are JSON. Image attachments are not included, since blobs don't
  survive JSON serialization. Individual chats can also be exported as Markdown
  from the sidebar menu.
