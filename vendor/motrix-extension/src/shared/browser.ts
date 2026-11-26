// Downlink adapter: upstream protocol modules only use extension-local storage.
// Credentials stay out of sync storage and out of ordinary downloader settings.
export const extensionBrowser = globalThis.browser ?? globalThis.chrome;
