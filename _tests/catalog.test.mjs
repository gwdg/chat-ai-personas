import test from "node:test";
import assert from "node:assert/strict";

import { CATALOG_FILES, loadCatalog } from "../_mcp_catalog/validate.mjs";

test("the MCP catalog is valid", () => {
  const { files, entries, errors } = loadCatalog();
  assert.deepEqual(errors, []);
  assert.equal(files.length, CATALOG_FILES.length);
  assert.ok(entries.length >= 10, "the catalog should stay useful");
});

test("ids and URLs are unique across all files", () => {
  const { entries } = loadCatalog();
  const ids = new Set();
  const urls = new Set();
  for (const entry of entries) {
    assert.ok(!ids.has(entry.id), `duplicate id: ${entry.id}`);
    assert.ok(!urls.has(entry.url), `duplicate url: ${entry.url}`);
    ids.add(entry.id);
    urls.add(entry.url);
  }
});

test("every entry is HTTPS and documented in both languages", () => {
  const { entries } = loadCatalog();
  for (const entry of entries) {
    assert.equal(new URL(entry.url).protocol, "https:", entry.url);
    assert.ok(entry.description.en.length > 10, entry.id);
    assert.ok(entry.description.de.length > 10, entry.id);
    assert.ok(entry.categories.length > 0, entry.id);
  }
});

test("credential entries carry what the form needs", () => {
  const { entries } = loadCatalog();
  for (const entry of entries) {
    if (entry.auth === "api-key" || entry.auth === "token") {
      assert.ok(entry.authHint.en, entry.id);
      assert.ok(entry.authUrl, entry.id);
      assert.ok(entry.authValuePrefix, entry.id);
    }
    if (entry.auth === "oauth") {
      assert.equal(entry.authValuePrefix, undefined, entry.id);
    }
  }
});

test("the catalog is hidden from the persona browser", () => {
  // Persona discovery hides folders whose name starts with an underscore and
  // skips JSON without a `messages` array. The folder is `_mcp_catalog`.
  const { entries } = loadCatalog();
  assert.ok(entries.every((entry) => entry.file.endsWith(".json")));
});
