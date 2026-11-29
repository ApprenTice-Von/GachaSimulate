import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { URL } from "node:url";
import { createServer } from "vite";

test("the Tauri development page loads its renderer module", async () => {
  const server = await createServer({
    configFile: "vite.tauri.config.ts",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });

  try {
    const template = await readFile(
      join(server.config.root, "index.html"),
      "utf8",
    );
    const html = await server.transformIndexHtml("/", template);
    const modules = Array.from(
      html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g),
      ([, src]) => new URL(src, "http://localhost/").pathname,
    );
    const entries = modules.filter((url) => url !== "/@vite/client");
    assert.ok(entries.length > 0, "The page must load a renderer entry module");
    for (const url of entries) {
      const module = await server.transformRequest(url);
      assert.ok(module?.code, `Vite must serve the entry module ${url}`);
    }
  } finally {
    await server.close();
  }
});
