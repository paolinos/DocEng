import { readFileSync } from "fs";
import { join, resolve } from "path";
import { createSwaggerFetch } from "../lib/swaggerProxy";
import type { SwaggerFetch } from "../lib/swaggerProxy";

/**
 * Behavior tests for the Swagger "Try it out" fetch shim, plus source/config
 * contract guards: the plugin wiring (Cargo dependency, Rust registration,
 * capability scope, component prop) has no runtime test surface from the JS
 * side, so any accidental removal fails here instead of shipping requests
 * back through the CORS-blocked webview fetch.
 */

const ROOT = resolve(__dirname, "..", "..");

function read(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), "utf8");
}

describe("createSwaggerFetch", () => {
  function makeDeps(options: {
    inTauri: boolean;
    pluginFetch?: jest.Mock;
    browserFetch?: jest.Mock;
  }) {
    const pluginFetch = options.pluginFetch ?? jest.fn().mockResolvedValue("plugin-response");
    const browserFetch = options.browserFetch ?? jest.fn().mockResolvedValue("browser-response");
    const loadPluginFetch = jest.fn().mockResolvedValue({ fetch: pluginFetch });
    const fetchImpl: SwaggerFetch = createSwaggerFetch({
      isTauriEnv: () => options.inTauri,
      loadPluginFetch,
      browserFetch: browserFetch as unknown as typeof globalThis.fetch,
    });
    return { fetchImpl, pluginFetch, browserFetch, loadPluginFetch };
  }

  it("routes through the http plugin inside Tauri", async () => {
    const d = makeDeps({ inTauri: true });
    const response = await d.fetchImpl("https://api.example.com/pets", { method: "GET" });

    expect(d.loadPluginFetch).toHaveBeenCalledTimes(1);
    expect(d.pluginFetch).toHaveBeenCalledWith("https://api.example.com/pets", {
      method: "GET",
    });
    expect(d.browserFetch).not.toHaveBeenCalled();
    expect(response).toBe("plugin-response");
  });

  it("uses the browser fetch outside Tauri without loading the plugin", async () => {
    const d = makeDeps({ inTauri: false });
    const response = await d.fetchImpl("/pets", { method: "POST" });

    expect(d.loadPluginFetch).not.toHaveBeenCalled();
    expect(d.browserFetch).toHaveBeenCalledWith("/pets", { method: "POST" });
    expect(response).toBe("browser-response");
  });

  it("passes Request objects through untouched (body and abort signal survive)", async () => {
    const d = makeDeps({ inTauri: true });
    const controller = new AbortController();
    const request = new Request("https://api.example.com/pets", {
      method: "POST",
      body: JSON.stringify({ name: "rex" }),
      signal: controller.signal,
    });

    await d.fetchImpl(request);

    // The plugin receives the original Request instance; the shim must not
    // rebuild it (rebuilding drops the stream body / signal).
    expect(d.pluginFetch.mock.calls[0][0]).toBe(request);
  });

  it("propagates plugin rejections (scope denial, cancellation) to the caller", async () => {
    const failure = new Error("denied url");
    const d = makeDeps({ inTauri: true, pluginFetch: jest.fn().mockRejectedValue(failure) });

    await expect(d.fetchImpl("https://evil.example/")).rejects.toBe(failure);
  });
});

describe("swagger proxy wiring stays in place", () => {
  it("Swagger UI is given the proxied fetch", () => {
    const preview = read("src/components/preview/ApiSpecPreview.tsx");
    expect(preview).toMatch(/import \{ swaggerProxyFetch \} from "\.\.\/\.\.\/lib\/swaggerProxy"/);
    expect(preview).toMatch(/fn: \{ fetch: swaggerProxyFetch \}/);
  });

  it("the http plugin is declared on both sides", () => {
    expect(read("package.json")).toContain('"@tauri-apps/plugin-http"');
    expect(read("src-tauri/Cargo.toml")).toContain("tauri-plugin-http");
    expect(read("src-tauri/src/lib.rs")).toContain("tauri_plugin_http::init()");
  });

  it("the capability grants http fetch for any http/https origin", () => {
    const capabilities = JSON.parse(read("src-tauri/capabilities/default.json"));
    const http = capabilities.permissions.find(
      (permission: { identifier?: string }) => permission?.identifier === "http:default",
    );
    expect(http).toBeDefined();
    expect(http.allow).toEqual(
      expect.arrayContaining([{ url: "http://**" }, { url: "https://**" }]),
    );
  });

  it("the default export binds real detection and the real plugin import", () => {
    const source = read("src/lib/swaggerProxy.ts");
    expect(source).toContain('import("@tauri-apps/plugin-http")');
    expect(source).toContain("__TAURI_INTERNALS__");
  });
});
