import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig, lazyPlugins } from "vite-plus";

// Project sites are served from /<repo>/, user sites from /. The Pages workflow
// passes the right one through from actions/configure-pages.
const basePath = process.env.PAGES_BASE_PATH ?? "";

const packageJson = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

function gitCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

const buildInfo = {
  version: packageJson.version,
  commit: gitCommit(),
  builtAt: new Date().toISOString(),
};

/**
 * Stamps public/sw.js with the build's precache list and a content-derived
 * cache version. Using Vite's manifest avoids hard-coding hashed asset names,
 * and hashing file contents means an icon or manifest change also ships a new
 * service worker.
 */
function serviceWorkerPlugin() {
  let outDir = "";

  return {
    name: "aiui-service-worker",
    apply: "build" as const,
    configResolved(config: { root: string; build: { outDir: string } }) {
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      if (!outDir) throw new Error("Service worker plugin ran before config was resolved.");

      const manifest = JSON.parse(
        await readFile(resolve(outDir, ".vite/manifest.json"), "utf8"),
      ) as Record<string, { file?: string; css?: string[]; assets?: string[] }>;

      const publicFiles = [
        "manifest.json",
        "favicon.svg",
        "icon.svg",
        "icon-maskable.svg",
        "icon-192.png",
        "icon-512.png",
        "icon-maskable-512.png",
        "apple-touch-icon.png",
      ];

      const precache = new Set(["./", "index.html", ...publicFiles]);
      for (const entry of Object.values(manifest)) {
        if (entry.file) precache.add(entry.file);
        for (const css of entry.css ?? []) precache.add(css);
        for (const asset of entry.assets ?? []) precache.add(asset);
      }

      const files = [...precache].sort();
      const version = createHash("sha256");
      for (const file of files) version.update(file).update("\0");
      for (const file of ["index.html", ...publicFiles]) {
        version.update(await readFile(resolve(outDir, file)));
      }
      const buildId = version.digest("hex").slice(0, 12);

      const swPath = resolve(outDir, "sw.js");
      const source = await readFile(swPath, "utf8");
      const cacheAssignment = 'const CACHE = "aiui-__BUILD_ID__";';
      const precacheAssignment = "const PRECACHE = __PRECACHE__;";
      if (!source.includes(cacheAssignment) || !source.includes(precacheAssignment)) {
        throw new Error("public/sw.js is missing its build placeholders.");
      }
      await writeFile(
        swPath,
        source
          .replace(cacheAssignment, `const CACHE = "aiui-${buildId}";`)
          .replace(precacheAssignment, `const PRECACHE = ${JSON.stringify(files)};`),
      );
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  base: basePath.endsWith("/") ? basePath : `${basePath}/`,
  define: {
    __APP_VERSION__: JSON.stringify(buildInfo.version),
    __APP_COMMIT__: JSON.stringify(buildInfo.commit),
    __APP_BUILT_AT__: JSON.stringify(buildInfo.builtAt),
  },
  build: {
    // Written to .vite/manifest.json and read by the service worker plugin.
    manifest: true,
  },
  staged: {
    "*": "vp check --fix",
  },
  fmt: {},
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  plugins: lazyPlugins(() => [vue(), tailwindcss(), serviceWorkerPlugin()]),
});
