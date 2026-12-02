import { showToast } from "./toast";

const UPDATE_PROMPT_DURATION = 30_000;

/**
 * Production-only service worker registration.
 *
 * Dev intentionally skips this: a cached shell would fight Vite's HMR and
 * serve stale modules. The worker ships a new build id whenever any precached
 * file changes, so updates arrive as a toast rather than a hard refresh.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;

  let reloadRequested = false;

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadRequested) window.location.reload();
  });

  window.addEventListener("load", () => {
    void navigator.serviceWorker
      .register(new URL("sw.js", document.baseURI), { scope: import.meta.env.BASE_URL })
      .then((registration) => {
        const promptReload = (worker: ServiceWorker) => {
          showToast(
            "A new version is available",
            {
              label: "Reload",
              run: () => {
                reloadRequested = true;
                worker.postMessage({ type: "SKIP_WAITING" });
              },
            },
            UPDATE_PROMPT_DURATION,
          );
        };

        // A worker left waiting by an earlier visit.
        if (registration.waiting && navigator.serviceWorker.controller) {
          promptReload(registration.waiting);
        }

        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            // No controller means this is the first install, not an update.
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              promptReload(worker);
            }
          });
        });

        // This is a hash-routed SPA, so it can stay open for days without a
        // document navigation. Re-check when the user comes back to the tab.
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") {
            void registration.update().catch(() => {});
          }
        });
      })
      .catch((error) => {
        console.warn("Service worker registration failed", error);
      });
  });
}
