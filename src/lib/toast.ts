import { readonly, ref } from "vue";

/**
 * One transient notification at a time. This exists mainly to make destructive
 * actions undoable: a chat or message disappears immediately, and the toast
 * keeps its contents in memory until the window closes or the user acts.
 */
export interface ToastAction {
  label: string;
  run: () => void | Promise<void>;
}

interface Toast {
  id: number;
  message: string;
  action?: ToastAction;
}

const DEFAULT_DURATION = 7000;

const active = ref<Toast | null>(null);
let sequence = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let remaining = 0;
let startedAt = 0;

function clearTimer() {
  if (!timer) return;
  clearTimeout(timer);
  timer = null;
}

/** Hovering or focusing the toast should not race the reader. */
function schedule(duration: number) {
  remaining = duration;
  startedAt = Date.now();
  timer = setTimeout(dismissToast, remaining);
}

export function showToast(
  message: string,
  action?: ToastAction,
  duration = DEFAULT_DURATION,
): void {
  clearTimer();
  active.value = { id: ++sequence, message, action };
  schedule(duration);
}

export function dismissToast(): void {
  clearTimer();
  active.value = null;
}

export async function runToastAction(): Promise<void> {
  const action = active.value?.action;
  dismissToast();
  if (!action) return;
  try {
    await action.run();
  } catch (error) {
    // The toast is already gone; make the failure visible instead of leaving
    // an unhandled rejection behind.
    console.error("Toast action failed", error);
  }
}

export function pauseToast(): void {
  if (!active.value || !timer) return;
  clearTimer();
  remaining = Math.max(0, remaining - (Date.now() - startedAt));
}

export function resumeToast(): void {
  if (!active.value || timer) return;
  // Give the user a beat to react even if they found it just before expiry.
  schedule(Math.max(remaining, 2000));
}

export const activeToast = readonly(active);
