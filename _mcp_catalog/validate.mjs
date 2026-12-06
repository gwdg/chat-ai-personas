#!/usr/bin/env node

// Offline validation for the public MCP server catalog.
//
// This file has no network access and no dependencies. `sync.mjs` imports the
// same functions before it probes anything, and `_tests/catalog.test.mjs` runs
// it in the repository's test suite.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const AUTH_KINDS = ["none", "api-key", "token", "oauth"];
export const CATEGORIES = ["research", "teaching", "development"];

/** One file per authentication kind; order matters for presentation. */
export const CATALOG_FILES = [
  { file: "no-login.json", auth: "none" },
  { file: "api-key.json", auth: "api-key" },
  { file: "token.json", auth: "token" },
  { file: "oauth.json", auth: "oauth" },
];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const CATALOG_ROOT = path.dirname(fileURLToPath(import.meta.url));

const isObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const nonEmpty = (value) => typeof value === "string" && value.trim() !== "";

/** A catalog URL must be a plain HTTPS address without credentials. */
export function normalizeCatalogUrl(value) {
  if (!nonEmpty(value)) return "";
  try {
    const url = new URL(String(value).trim());
    if (url.protocol !== "https:") return "";
    if (url.username || url.password) return "";
    return url.toString();
  } catch {
    return "";
  }
}

function validateLocalized(value, label, errors, { required = false } = {}) {
  if (value === undefined) {
    if (required) errors.push(`${label} is missing`);
    return;
  }
  if (!isObject(value)) {
    errors.push(`${label} must be an object with "en" and "de"`);
    return;
  }
  for (const language of ["en", "de"]) {
    if (!nonEmpty(value[language])) {
      errors.push(`${label}.${language} is empty`);
    }
  }
}

export function validateEntry(
  entry,
  { auth, file, seenIds, seenUrls },
) {
  const errors = [];
  const where = `${file}: ${entry?.id || entry?.name || "(unnamed server)"}`;

  if (!isObject(entry)) {
    return [`${file}: every server must be an object`];
  }
  if (!nonEmpty(entry.id) || !ID_PATTERN.test(entry.id)) {
    errors.push(`${where}: id must be lower-case words separated by dashes`);
  } else if (seenIds.has(entry.id)) {
    errors.push(`${where}: duplicate id`);
  }
  if (!nonEmpty(entry.name)) errors.push(`${where}: name is empty`);
  if (entry.name && entry.name.length > 80) {
    errors.push(`${where}: name is longer than 80 characters`);
  }

  const url = normalizeCatalogUrl(entry.url);
  if (!url) {
    errors.push(`${where}: url must be an absolute https address`);
  } else if (seenUrls.has(url)) {
    errors.push(`${where}: duplicate url ${url}`);
  }

  validateLocalized(entry.description, `${where}: description`, errors, {
    required: true,
  });

  if (!Array.isArray(entry.categories) || entry.categories.length === 0) {
    errors.push(`${where}: categories must list at least one category`);
  } else {
    const seen = new Set();
    for (const category of entry.categories) {
      if (!CATEGORIES.includes(category)) {
        errors.push(`${where}: unknown category "${category}"`);
      }
      if (seen.has(category)) {
        errors.push(`${where}: duplicate category "${category}"`);
      }
      seen.add(category);
    }
  }

  if (entry.homepage !== undefined && !normalizeCatalogUrl(entry.homepage)) {
    errors.push(`${where}: homepage must be an absolute https address`);
  }

  validateLocalized(entry.authNote, `${where}: authNote`, errors);
  validateLocalized(entry.authHint, `${where}: authHint`, errors);

  if (entry.authUrl !== undefined && !normalizeCatalogUrl(entry.authUrl)) {
    errors.push(`${where}: authUrl must be an absolute https address`);
  }

  if (auth === "api-key" || auth === "token") {
    validateLocalized(entry.authHint, `${where}: authHint`, errors, {
      required: true,
    });
    if (!entry.authUrl) errors.push(`${where}: authUrl is required`);
    if (!nonEmpty(entry.authValuePrefix)) {
      errors.push(`${where}: authValuePrefix is required (for example "Bearer ")`);
    }
  } else if (entry.authValuePrefix !== undefined) {
    errors.push(`${where}: authValuePrefix only belongs to api-key and token entries`);
  }

  if (entry.verified !== undefined && !ISO_DATE.test(String(entry.verified))) {
    errors.push(`${where}: verified must be a YYYY-MM-DD date`);
  }

  if (!errors.length && entry.id && url) {
    seenIds.add(entry.id);
    seenUrls.add(url);
  }
  return errors;
}

export function validateCatalogFile(data, { auth, file, seenIds, seenUrls }) {
  const errors = [];
  if (!isObject(data)) {
    return { entries: [], errors: [`${file}: the file must contain a JSON object`] };
  }
  if (data.version !== 1) {
    errors.push(`${file}: version must be 1`);
  }
  if (data.auth !== auth) {
    errors.push(`${file}: auth must be "${auth}", found "${data.auth}"`);
  }
  if (!ISO_DATE.test(String(data.updated))) {
    errors.push(`${file}: updated must be a YYYY-MM-DD date`);
  }
  if (!Array.isArray(data.servers) || data.servers.length === 0) {
    errors.push(`${file}: servers must be a non-empty array`);
    return { entries: [], errors };
  }

  const entries = [];
  for (const entry of data.servers) {
    const entryErrors = validateEntry(entry, { auth, file, seenIds, seenUrls });
    errors.push(...entryErrors);
    if (!entryErrors.length) {
      entries.push({
        ...entry,
        auth,
        file,
        url: normalizeCatalogUrl(entry.url),
      });
    }
  }
  return { entries, errors };
}

/** Reads and validates every catalog file below `root`. */
export function loadCatalog(root = CATALOG_ROOT) {
  const seenIds = new Set();
  const seenUrls = new Set();
  const entries = [];
  const errors = [];
  const files = [];

  for (const spec of CATALOG_FILES) {
    const fullPath = path.join(root, spec.file);
    if (!fs.existsSync(fullPath)) {
      errors.push(`${spec.file}: file is missing`);
      continue;
    }
    let data;
    try {
      data = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    } catch (error) {
      errors.push(`${spec.file}: invalid JSON (${error.message})`);
      continue;
    }
    const result = validateCatalogFile(data, {
      ...spec,
      seenIds,
      seenUrls,
    });
    errors.push(...result.errors);
    entries.push(...result.entries);
    files.push({ ...spec, path: fullPath, data });
  }

  return { files, entries, errors };
}

export function formatErrors(errors) {
  return errors.length
    ? errors.map((error) => `  - ${error}`).join("\n")
    : "  none";
}

function main() {
  const { files, entries, errors } = loadCatalog();
  if (errors.length) {
    console.error(`MCP catalog has ${errors.length} error(s):\n${formatErrors(errors)}`);
    process.exitCode = 1;
    return;
  }
  const counts = files
    .map(({ file, auth, data }) => `${file} (${auth}): ${data.servers.length}`)
    .join(", ");
  console.log(`MCP catalog is valid: ${entries.length} servers — ${counts}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
