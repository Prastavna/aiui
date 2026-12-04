import { ref } from "vue";

/**
 * Tiny module-level state for the command palette.
 *
 * The shortcut lives in the app shell while the trigger button lives in the
 * chat header and the palette itself is a sibling; a shared ref is the least
 * ceremony for three places to agree on one boolean.
 */
export const paletteOpen = ref(false);

export function openPalette(): void {
  paletteOpen.value = true;
}

export function closePalette(): void {
  paletteOpen.value = false;
}

export function togglePalette(): void {
  paletteOpen.value = !paletteOpen.value;
}
