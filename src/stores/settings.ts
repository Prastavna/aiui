import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from "@/lib/storage";
import type { AppSettings, GenerationParams, ModelRef, SavedPrompt } from "@/lib/types";
import { uid } from "@/lib/utils";

export const useSettingsStore = defineStore("settings", () => {
  const settings = ref<AppSettings>(loadSettings());

  watch(settings, (value) => saveSettings(value), { deep: true });

  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
  const systemDark = ref(prefersDark.matches);
  prefersDark.addEventListener("change", (event) => {
    systemDark.value = event.matches;
  });

  const isDark = computed(() =>
    settings.value.theme === "system" ? systemDark.value : settings.value.theme === "dark",
  );

  /** Keeps the mobile browser chrome in step with the app theme. */
  const themeColor = document.querySelector('meta[name="theme-color"]');

  watch(
    isDark,
    (dark) => {
      document.documentElement.classList.toggle("dark", dark);
      document.documentElement.style.colorScheme = dark ? "dark" : "light";
      themeColor?.setAttribute("content", dark ? "#131316" : "#fdfdfd");
    },
    { immediate: true },
  );

  function setTheme(theme: AppSettings["theme"]) {
    settings.value.theme = theme;
  }

  function toggleTheme() {
    setTheme(isDark.value ? "light" : "dark");
  }

  function setDefaultModel(model: ModelRef | null) {
    settings.value.defaultModel = model;
  }

  function setFallbackModel(model: ModelRef | null) {
    settings.value.fallbackModel = model;
  }

  function updateDefaults(patch: Partial<GenerationParams>) {
    settings.value.defaults = { ...settings.value.defaults, ...patch };
  }

  function addPrompt(title: string, prompt: string) {
    const text = prompt.trim();
    if (!text) return;
    settings.value.savedPrompts = [
      ...settings.value.savedPrompts,
      { id: uid(), title: title.trim() || "Untitled prompt", prompt: text },
    ];
  }

  function updatePrompt(id: string, patch: Partial<Omit<SavedPrompt, "id">>) {
    settings.value.savedPrompts = settings.value.savedPrompts.map((saved) =>
      saved.id === id ? { ...saved, ...patch } : saved,
    );
  }

  function removePrompt(id: string) {
    settings.value.savedPrompts = settings.value.savedPrompts.filter((saved) => saved.id !== id);
  }

  function reset() {
    settings.value = structuredClone(DEFAULT_SETTINGS);
  }

  function replace(next: AppSettings) {
    settings.value = {
      ...DEFAULT_SETTINGS,
      ...next,
      savedPrompts: Array.isArray(next.savedPrompts)
        ? next.savedPrompts
        : DEFAULT_SETTINGS.savedPrompts,
    };
  }

  return {
    settings,
    isDark,
    setTheme,
    toggleTheme,
    setDefaultModel,
    setFallbackModel,
    updateDefaults,
    addPrompt,
    updatePrompt,
    removePrompt,
    reset,
    replace,
  };
});
