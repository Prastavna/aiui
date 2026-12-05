# Changelog

All notable changes to aiui are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-05

### Added

- Multi-provider chat with presets for OpenAI, Anthropic, Google, OpenRouter,
  Groq, DeepSeek, Mistral, xAI, Together, Fireworks, Cerebras, Perplexity,
  Nebius, Hyperbolic, Novita, Ollama, LM Studio, llama.cpp, vLLM, and the local
  OpenCode server.
- Client-side PDF ingestion with text-layer extraction, scanned-page detection,
  and optional native PDF input on providers that support it.
- A saved prompt library that is available from the composer.
- Regenerated replies kept as switchable variants, plus Continue for answers cut
  off by the token limit.
- Command palette (`Cmd/Ctrl+K`), in-conversation find, and keyboard-first
  navigation.
- Token usage, optional cost estimates, and a context-budget meter.
- Per-chat drafts, pinned chats, and Markdown export for a single chat.
- Voice input through the browser's Web Speech API.
- Installable PWA support with an offline app shell, share target, and update
  prompts.

### Changed

- Settings is now searchable and split into a clearer section rail.
- Theme selection is a three-way segmented control: System, Light, and Dark.
- Settings gained a Changelog with unread tracking and an Advanced area for
  storage, diagnostics, raw settings JSON, and experimental controls.
- Provider keys still live in `localStorage`; exports omit them unless you
  explicitly include them.

### Security

- Markdown is rendered with raw HTML disabled, so model output cannot inject
  markup.
- API keys are stored in plain text by design. Use scoped, spend-limited keys
  and avoid shared machines.

### Fixed

- Sends no longer fail on IndexedDB `DataCloneError` from reactive proxies.
- Streamed Markdown is coalesced so long replies stay responsive.
- The mobile browser chrome colour follows the active light/dark theme.
