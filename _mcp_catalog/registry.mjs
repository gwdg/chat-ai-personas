#!/usr/bin/env node

// Discover candidates in the official MCP registry and compare them with the
// curated catalog. Nothing is added automatically — run the script, read the
// result, then edit the matching file by hand.
//
//   node _mcp_catalog/registry.mjs --search "bioinformatics"
//   node _mcp_catalog/registry.mjs --search "arxiv" --probe
//   node _mcp_catalog/registry.mjs --search "pubmed" --limit 50 --json
//   node _mcp_catalog/registry.mjs --search "physics" --write-candidates
//
// `--probe` uses the same browser-like check as sync.mjs (CORS + initialize).

import fs from "node:fs";
import path from "node:path";

import { CATALOG_ROOT, loadCatalog, normalizeCatalogUrl } from "./validate.mjs";
import {
  DEFAULT_ORIGIN,
  DEFAULT_TIMEOUT_MS,
  isUsable,
  probeServer,
} from "./probe.mjs";

const REGISTRY_URL = "https://registry.modelcontextprotocol.io/v0/servers";
const CANDIDATES_FILE = path.join(CATALOG_ROOT, "candidates.json");

const args = parseArgs(process.argv.slice(2));
const search = String(args.search || args._?.[0] || "").trim();
const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100);
const origin = args.origin || DEFAULT_ORIGIN;
const timeout = Number(args.timeout) || DEFAULT_TIMEOUT_MS;

function parseArgs(argv) {
  const parsed = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      parsed._.push(token);
      continue;
    }
    const [name, inline] = token.slice(2).split("=");
    if (inline !== undefined) {
      parsed[name] = inline;
    } else if (argv[index + 1] && !argv[index + 1].startsWith("--")) {
      parsed[name] = argv[index + 1];
      index += 1;
    } else {
      parsed[name] = true;
    }
  }
  return parsed;
}

async function searchRegistry(query) {
  const url = new URL(REGISTRY_URL);
  if (query) url.searchParams.set("search", query);
  url.searchParams.set("limit", String(limit));
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`Registry answered HTTP ${response.status}`);
  }
  const body = await response.json();
  return Array.isArray(body?.servers) ? body.servers : [];
}

function candidatesFrom(rows) {
  const seen = new Set();
  const candidates = [];
  for (const row of rows) {
    const server = row?.server;
    const meta = row?._meta?.["io.modelcontextprotocol.registry/official"];
    if (!server || meta?.status !== "active" || meta?.isLatest === false) continue;
    for (const remote of server.remotes || []) {
      if (!/^(streamable-http|http)$/i.test(remote.type || "")) continue;
      const url = normalizeCatalogUrl(remote.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const secretHeaders = (remote.headers || []).filter(
        (header) => header.isSecret || header.isRequired,
      );
      candidates.push({
        registryName: server.name || "",
        title: server.title || server.name || url,
        description: server.description || "",
        url,
        websiteUrl: server.websiteUrl || "",
        version: server.version || "",
        remoteType: remote.type,
        headers: remote.headers || [],
        requiresSecret: secretHeaders.length > 0,
        secretHeaders: secretHeaders.map((header) => header.name),
      });
    }
  }
  return candidates;
}

function formatTable(candidates) {
  const lines = [
    "| Registry server | URL | Auth (from registry) |",
    "| --- | --- | --- |",
  ];
  for (const candidate of candidates) {
    const auth = candidate.requiresSecret
      ? `${candidate.secretHeaders.join(", ")} (secret)`
      : "none declared";
    lines.push(`| ${candidate.title} | ${candidate.url} | ${auth} |`);
  }
  return lines.join("\n");
}

async function probeAll(candidates) {
  const results = [];
  let index = 0;
  async function run() {
    while (index < candidates.length) {
      const candidate = candidates[index];
      index += 1;
      results.push(
        await probeServer(
          {
            id: candidate.registryName || candidate.url,
            name: candidate.title,
            url: candidate.url,
            auth: "unknown",
            file: "registry",
          },
          { origin, timeout },
        ),
      );
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, run));
  return results;
}

async function main() {
  if (!search) {
    console.error(
      "Usage: node _mcp_catalog/registry.mjs --search <terms> [--limit 20] [--probe] [--json] [--write-candidates]",
    );
    process.exitCode = 1;
    return;
  }

  const { entries } = loadCatalog();
  const known = new Set(entries.map((entry) => entry.url));
  const rows = await searchRegistry(search);
  const candidates = candidatesFrom(rows).filter(
    (candidate) => !known.has(candidate.url),
  );

  if (candidates.length === 0) {
    console.log(`No new streamable-HTTP candidates for "${search}".`);
    return;
  }

  console.log(
    `${candidates.length} candidate(s) for "${search}" that are not in the catalog:\n`,
  );
  console.log(formatTable(candidates));

  if (args.probe) {
    console.log("\nProbing…");
    const results = await probeAll(candidates);
    const byUrl = new Map(results.map((result) => [result.url, result]));
    for (const candidate of candidates) {
      const result = byUrl.get(candidate.url);
      const mark = isUsable(result) ? "✓" : "✗";
      const detail =
        result?.status === "ok"
          ? `${result.serverName || "MCP"} · ${result.toolCount ?? "?"} tools`
          : result?.status === "auth-required"
            ? "credential required"
            : result?.error || "failed";
      console.log(`${mark} ${candidate.url} — ${detail}`);
    }
    const failed = results.filter((result) => !isUsable(result)).length;
    if (failed) console.log(`${failed} candidate(s) are not usable from a browser.`);
  }

  if (args["write-candidates"]) {
    const payload = {
      generatedAt: new Date().toISOString(),
      query: search,
      note: "Review these entries and copy the suitable ones into no-login/api-key/token/oauth.json. Nothing is merged automatically.",
      servers: candidates,
    };
    fs.writeFileSync(CANDIDATES_FILE, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`\nWrote ${path.relative(process.cwd(), CANDIDATES_FILE)}.`);
  }

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          query: search,
          total: candidates.length,
          candidates: candidates.map((candidate) => ({
            ...candidate,
            description: candidate.description,
          })),
        },
        null,
        2,
      ),
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
