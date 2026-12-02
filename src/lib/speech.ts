/**
 * Dictation through the browser's speech recognition. There is no backend and
 * no provider key involved: the browser captures the microphone and hands back
 * transcripts. Chrome and Safari expose this as SpeechRecognition /
 * webkitSpeechRecognition; Firefox currently exposes neither.
 *
 * The `SpeechRecognition` interface itself is still missing from TypeScript's
 * DOM lib (the event and result types are there), so the shape used here is
 * declared locally.
 */
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

/** Errors that mean restarting would only fail again. */
const FATAL_ERRORS: SpeechRecognitionErrorCode[] = [
  "not-allowed",
  "service-not-allowed",
  "audio-capture",
  "network",
  "language-not-supported",
  "phrases-not-supported",
];

export function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const scope = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

/** Recognition needs HTTPS (or localhost) as well as a supporting browser. */
export function isSpeechSupported(): boolean {
  if (getSpeechRecognitionConstructor() === null) return false;
  return window.isSecureContext;
}

/**
 * Turns a recognition error code into something worth showing. Codes we can
 * safely ignore (a pause, or our own stop) return null.
 */
export function describeSpeechError(code: SpeechRecognitionErrorCode): string | null {
  switch (code) {
    case "not-allowed":
      return "Microphone access was blocked. Allow it for this site, then try again.";
    case "service-not-allowed":
      return "Voice input is blocked in this browser. Try Chrome, Edge or Safari.";
    case "audio-capture":
      return "No microphone was found. Check your device and try again.";
    case "network":
      return "Speech recognition can't reach its service. Check your connection and try again.";
    case "language-not-supported":
      return "Voice input doesn't support your language in this browser.";
    case "phrases-not-supported":
      return "Voice input isn't available in this browser.";
    case "no-speech":
    case "aborted":
      return null;
  }
}

/**
 * Inserts a finished transcript at the caret, adding a space only where the
 * speech would otherwise collide with existing text. Kept pure so it can be
 * tested without a browser.
 */
export function insertTranscript(
  value: string,
  transcript: string,
  start: number,
  end: number,
): { value: string; caret: number } {
  const spoken = transcript.trim().replace(/\s+/g, " ");
  if (!spoken) return { value, caret: start };

  const before = value.slice(0, start);
  const after = value.slice(end);
  const leading = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const trailing = after.length > 0 && !/^[\s.,!?;:)\]}%]/.test(after) ? " " : "";
  const insertion = `${leading}${spoken}${trailing}`;

  return {
    value: `${before}${insertion}${after}`,
    caret: before.length + insertion.length,
  };
}

export interface DictationCallbacks {
  /** A finished phrase, ready to put in the message. */
  onFinal: (transcript: string) => void;
  /** The still-changing tail of what the user is saying. Display only. */
  onInterim?: (transcript: string) => void;
  onError?: (message: string) => void;
  onStart?: () => void;
  onEnd?: () => void;
}

export interface DictationHandle {
  /** Stop and keep whatever phrase was still being recognised. */
  stop: () => void;
  /** Stop and throw away the phrase still being recognised. */
  abort: () => void;
}

/**
 * Starts dictation and keeps it running across the pauses where Chrome ends a
 * session on its own. Returns null when the browser has no recognition API.
 */
export function startDictation(
  callbacks: DictationCallbacks,
  options: { lang?: string } = {},
): DictationHandle | null {
  const RecognitionOrNull = getSpeechRecognitionConstructor();
  if (!RecognitionOrNull) return null;
  const Recognition: SpeechRecognitionConstructor = RecognitionOrNull;

  let recognition: SpeechRecognitionLike | null = null;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let finished = false;
  let restartAllowed = true;

  function finish() {
    if (finished) return;
    finished = true;
    callbacks.onEnd?.();
  }

  function clearRestart() {
    if (restartTimer === null) return;
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  function begin() {
    if (stopped || finished) return;

    const instance = new Recognition();
    recognition = instance;
    callbacks.onInterim?.("");
    instance.lang = options.lang ?? navigator.language;
    instance.continuous = true;
    instance.interimResults = true;
    instance.maxAlternatives = 1;

    instance.onstart = () => callbacks.onStart?.();

    instance.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) finalText += transcript;
        else interimText += transcript;
      }
      if (finalText.trim()) callbacks.onFinal(finalText);
      callbacks.onInterim?.(interimText.trim());
    };

    instance.onerror = (event) => {
      const message = describeSpeechError(event.error);
      if (FATAL_ERRORS.includes(event.error)) {
        restartAllowed = false;
        clearRestart();
      }
      if (message) callbacks.onError?.(message);
    };

    instance.onend = () => {
      recognition = null;
      // Chrome also ends sessions on its own after a pause. Restart unless the
      // user stopped, the tab went away, or the error makes retrying pointless.
      if (stopped || !restartAllowed || document.visibilityState === "hidden") {
        finish();
        return;
      }
      restartTimer = setTimeout(begin, 250);
    };

    try {
      instance.start();
    } catch {
      // A previous instance may still be shutting down; try once more shortly.
      recognition = null;
      restartTimer = setTimeout(begin, 400);
    }
  }

  begin();

  function shutdown(discard: boolean) {
    if (stopped) return;
    stopped = true;
    clearRestart();
    // stop() lets the browser flush the phrase being spoken; abort() throws it
    // away, which is what sending or disabling the composer wants.
    try {
      if (discard) recognition?.abort();
      else recognition?.stop();
    } catch {
      // Already stopped.
    }
    recognition = null;
    finish();
  }

  return {
    stop: () => shutdown(false),
    abort: () => shutdown(true),
  };
}
