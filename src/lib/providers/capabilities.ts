import type { Protocol } from "@/lib/types";

/**
 * Protocols whose AI SDK model accepts a PDF as a `file` part. This is the
 * narrow set documented by the SDK today: OpenAI, Anthropic, and Google.
 * OpenAI-compatible servers vary, so they stay text-only until a provider has
 * an explicit opt-in.
 */
export function supportsNativePdf(protocol: Protocol): boolean {
  return protocol === "openai" || protocol === "anthropic" || protocol === "google";
}

/** Native PDF payload limits we can enforce before a request leaves the page. */
export function nativePdfLimits(protocol: Protocol): { maxBytes: number; maxPages: number } | null {
  switch (protocol) {
    case "anthropic":
      // 32 MB request, 600 pages. 100 applies to 200k-context models; the
      // smaller documented ceiling is the safe preflight here.
      return { maxBytes: 20 * 1024 * 1024, maxPages: 100 };
    case "openai":
      return { maxBytes: 20 * 1024 * 1024, maxPages: 100 };
    case "google":
      return { maxBytes: 20 * 1024 * 1024, maxPages: 1000 };
    default:
      return null;
  }
}
