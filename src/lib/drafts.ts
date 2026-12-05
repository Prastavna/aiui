/**
 * Per-chat composer drafts.
 *
 * The composer is recreated whenever the route switches chats, so unsent text
 * used to disappear on navigation or reload. Drafts are tiny strings, which
 * makes localStorage the right store — no IndexedDB ceremony, and they survive
 * a crash without needing to be tied to a saved chat.
 */
const DRAFTS_KEY = "aiui:drafts:v1";
/** A new, unsaved chat is a real place to keep a draft too. */
const NEW_CHAT_KEY = "new";
const MAX_AGE_MS = 30 * 86_400_000;

interface Draft {
  text: string;
  updatedAt: number;
}

type DraftMap = Record<string, Draft>;

function keyFor(chatId: string | null): string {
  return chatId ?? NEW_CHAT_KEY;
}

function load(): DraftMap {
  try {
    const raw = localStorage.getItem(DRAFTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};

    const now = Date.now();
    const drafts: DraftMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const draft = value as Partial<Draft>;
      if (typeof draft.text !== "string") continue;
      if (typeof draft.updatedAt === "number" && now - draft.updatedAt > MAX_AGE_MS) continue;
      drafts[key] = { text: draft.text, updatedAt: draft.updatedAt ?? now };
    }
    return drafts;
  } catch {
    return {};
  }
}

function save(drafts: DraftMap): void {
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
  } catch {
    // A full quota should never break typing.
  }
}

export function readDraft(chatId: string | null): string {
  return load()[keyFor(chatId)]?.text ?? "";
}

export function writeDraft(chatId: string | null, text: string): void {
  const drafts = load();
  const key = keyFor(chatId);

  if (!text.trim()) {
    if (!(key in drafts)) return;
    delete drafts[key];
  } else {
    drafts[key] = { text, updatedAt: Date.now() };
  }
  save(drafts);
}

/** Drops the draft when the chat it belonged to is deleted. */
export function deleteDraft(chatId: string): void {
  const drafts = load();
  if (!(chatId in drafts)) return;
  delete drafts[chatId];
  save(drafts);
}

/** Number of chats (including the unsaved one) that currently hold a draft. */
export function countDrafts(): number {
  return Object.values(load()).filter((draft) => draft.text.trim().length > 0).length;
}

export function clearDrafts(): void {
  try {
    localStorage.removeItem(DRAFTS_KEY);
  } catch {
    // Nothing to do if storage is unavailable.
  }
}
