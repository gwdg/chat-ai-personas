#!/usr/bin/env node

// Live check for the public MCP server catalog.
//
//   node _mcp_catalog/sync.mjs              # check every entry, write a report
//   node _mcp_catalog/sync.mjs --write      # also refresh "verified" dates
//   node _mcp_catalog/sync.mjs --only=token # one file or auth kind
//   node _mcp_catalog/sync.mjs --json       # machine-readable output
//
// A server passes when the browser could use it: HTTPS, a CORS preflight that
// allows the request headers, and either a JSON-RPC answer to `initialize`
// (no auth) or a 401/403 with CORS (api-key, token, oauth — the credential is
// supplied by the user). Network access is required; nothing is installed.

import fs from "node:fs";
import path from "node:path";

import {
  CATALOG_FILES,
  CATALOG_ROOT,
  loadCatalog,
} from "./validate.mjs";
import {
  DEFAULT_ORIGIN,
  DEFAULT_TIMEOUT_MS,
  isUsable,
  probeServer,
} from "./probe.mjs";

const REPORT_JSON = path.join(CATALOG_ROOT, "sync-report.json");
const REPORT_MD = path.join(CATALOG_ROOT, "sync-report.md");

const args = parseArgs(process.argv.slice(2));
const origin = args.origin || DEFAULT_ORIGIN;
const timeout = Number(args.timeout) || DEFAULT_TIMEOUT_MS;
const write = Boolean(args.write);
const only = args.only || "";
const today = new Date().toISOString().slice(0, 10);

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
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

function matchesOnly(entry) {
  if (!only) return true;
  return entry.file === `${only}.json` || entry.auth === only || entry.id === only;
}

async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function writeReport(results) {
  const summary = {
    checkedAt: new Date().toISOString(),
    origin,
    total: results.length,
    ok: results.filter((item) => item.status === "ok").length,
    authRequired: results.filter((item) => item.status === "auth-required").length,
    failed: results.filter((item) => !isUsable(item)).length,
  };
  fs.writeFileSync(
    REPORT_JSON,
    `${JSON.stringify({ summary, servers: results }, null, 2)}\n`,
  );
  const lines = [
    "# MCP catalog check",
    "",
    `Checked ${summary.total} servers on ${summary.checkedAt} from origin \`${origin}\`.`,
    "",
    `- working: ${summary.ok}`,
    `- reachable, credential required: ${summary.authRequired}`,
    `- failed: ${summary.failed}`,
    "",
    "| Server | File | Status | HTTP | CORS | Tools | Note |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...results.map(
      (item) =>
        `| ${item.name} | ${item.file} | ${item.status} | ${item.httpStatus || "—"} | ${item.cors ? "yes" : "no"} | ${item.toolCount ?? "—"} | ${item.error || ""} |`,
    ),
    "",
  ];
  fs.writeFileSync(REPORT_MD, lines.join("\n"));
  return summary;
}

function refreshVerifiedDates(results) {
  const passed = new Set(
    results.filter((item) => isUsable(item)).map((item) => item.url),
  );
  let changedFiles = 0;
  let changedEntries = 0;

  for (const spec of CATALOG_FILES) {
    const fullPath = path.join(CATALOG_ROOT, spec.file);
    if (!fs.existsSync(fullPath)) continue;
    const data = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    let changed = false;
    for (const entry of data.servers) {
      const url = new URL(String(entry.url).trim()).toString();
      if (!passed.has(url)) continue;
      if (entry.verified !== today) {
        entry.verified = today;
        changed = true;
        changedEntries += 1;
      }
    }
    if (changed) {
      data.updated = today;
      fs.writeFileSync(fullPath, `${JSON.stringify(data, null, 2)}\n`);
      changedFiles += 1;
    }
  }
  return { changedFiles, changedEntries };
}

async function main() {
  const { entries, errors } = loadCatalog();
  if (errors.length) {
    console.error(
      `Fix the catalog before probing:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
    );
    process.exitCode = 1;
    return;
  }

  const selected = entries.filter(matchesOnly);
  if (selected.length === 0) {
    console.error(`No catalog entry matches --only=${only}`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `Checking ${selected.length} MCP servers from origin ${origin} (timeout ${timeout} ms)…`,
  );
  const results = await pool(selected, Number(args.concurrency) || 4, (entry) =>
    probeServer(entry, { origin, timeout }),
  );
  const summary = writeReport(results);

  for (const item of results) {
    const mark = isUsable(item)
      ? item.status === "ok"
        ? "✓"
        : "•"
      : "✗";
    const detail =
      item.status === "ok"
        ? `${item.serverName || "MCP"} · ${item.toolCount ?? "?"} tools`
        : item.status === "auth-required"
          ? "credential required (expected)"
          : item.error;
    console.log(
      `${mark} ${item.id.padEnd(18)} ${String(item.httpStatus || "—").padEnd(4)} ${
        item.cors ? "cors " : "nocors"
      } ${detail}`,
    );
  }

  console.log(
    `\n${summary.ok} working, ${summary.authRequired} credential-gated, ${summary.failed} failed.`,
  );
  console.log(`Report: ${path.relative(process.cwd(), REPORT_JSON)}`);

  if (write) {
    const updated = refreshVerifiedDates(results);
    console.log(
      `Updated ${updated.changedEntries} verified date(s) in ${updated.changedFiles} file(s).`,
    );
  }

  if (args.json) {
    console.log(JSON.stringify({ summary, servers: results }, null, 2));
  }
  if (summary.failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
