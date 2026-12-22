/**
 * Fetch implementation for Swagger UI's "Try it out" requests.
 *
 * Inside the Tauri webview, requests are routed through `tauri-plugin-http`
 * so they run in the Rust backend: no CORS preflight, no origin mismatch
 * with the target API. The plugin enforces its capability URL scope
 * (any http/https origin, see src-tauri/capabilities/default.json).
 *
 * Outside Tauri (e.g. the plain `vite dev` browser page) the browser's own
 * fetch is used, where CORS applies again — matching the browser's limits.
 *
 * Requests pass through untouched: Swagger UI builds `Request` objects with
 * bodies and abort signals, and the plugin's `fetch` normalizes them itself.
 * Re-wrapping here would only risk dropping the stream or the signal.
 */

export type SwaggerFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface SwaggerFetchDeps {
  /** True inside a Tauri webview (mirrors `isTauri()`'s own check). */
  isTauriEnv: () => boolean;
  /** Resolves the http plugin module; lazy so non-Tauri runs never load it. */
  loadPluginFetch: () => Promise<{ fetch: SwaggerFetch }>;
  browserFetch: typeof globalThis.fetch;
}

export function createSwaggerFetch(deps: SwaggerFetchDeps): SwaggerFetch {
  return (input, init) =>
    deps.isTauriEnv()
      ? deps.loadPluginFetch().then((plugin) => plugin.fetch(input, init))
      : deps.browserFetch(input, init);
}

export const swaggerProxyFetch: SwaggerFetch = createSwaggerFetch({
  isTauriEnv: () =>
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window,
  loadPluginFetch: () => import("@tauri-apps/plugin-http"),
  browserFetch: (input, init) => globalThis.fetch(input, init),
});
