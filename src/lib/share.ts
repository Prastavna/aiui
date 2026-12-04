/**
 * Web Share Target support.
 *
 * The manifest registers the app as a share destination. Android and desktop
 * Chrome deliver shares as a GET to `/?title=…&text=…&url=…`; this turns that
 * into a composer draft. The inputs are untrusted, so they are only ever put
 * into the textarea — never sent until the user presses send.
 */
export interface ShareIntent {
  title: string;
  /** Title/text/url combined into something worth putting in the composer. */
  prompt: string;
}

/** Shares can legitimately be long articles; keep a paste-sized ceiling. */
const MAX_LENGTH = 20_000;

export function readShareIntent(search: string): ShareIntent | null {
  const params = new URLSearchParams(search);
  const title = (params.get("title") ?? "").trim();
  const text = (params.get("text") ?? "").trim();
  const url = (params.get("url") ?? "").trim();

  if (!title && !text && !url) return null;

  const body = [text, url].filter(Boolean).join("\n\n") || title;
  return {
    title,
    prompt: body.slice(0, MAX_LENGTH),
  };
}

/** Reads the intent and removes it from the address bar so a refresh is clean. */
export function takeShareIntent(): ShareIntent | null {
  const intent = readShareIntent(window.location.search);
  if (!intent) return null;

  const url = new URL(window.location.href);
  url.search = "";
  history.replaceState(history.state, "", url);
  return intent;
}
