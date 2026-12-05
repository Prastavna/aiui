/**
 * Build metadata injected by vite.config.ts. Keeping it in one module means
 * the settings page and any future about screen read the same values.
 */
export const APP_VERSION: string = __APP_VERSION__;
export const APP_COMMIT: string = __APP_COMMIT__;
export const APP_BUILT_AT: string = __APP_BUILT_AT__;
