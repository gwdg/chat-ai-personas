// Minimal MCP probe used by `sync.mjs` and `registry.mjs`.
//
// It speaks Streamable HTTP like the Chat AI client (browser fetch, JSON POST,
// SSE or JSON answers), so a server that passes here is one the browser can
// reach from the configured origin.

const PROTOCOL_VERSION = "2025-06-18";
const CLIENT_INFO = { name: "chat-ai-catalog-sync", version: "1.0.0" };
export const DEFAULT_ORIGIN = "https://chat-ai.academiccloud.de";
export const DEFAULT_TIMEOUT_MS = 15_000;

function withTimeout(timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
    },
  };
}

async function request(url, init, timeout) {
  const guard = withTimeout(timeout);
  try {
    const response = await fetch(url, { ...init, signal: guard.signal });
    const text = await response.text();
    return { response, text };
  } finally {
    guard.clear();
  }
}

function corsAllows(response, origin) {
  const value = response.headers.get("access-control-allow-origin");
  if (!value) return false;
  return value === "*" || value === origin;
}

async function preflight(url, origin, timeout, requestedHeaders) {
  try {
    const { response } = await request(
      url,
      {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": requestedHeaders.join(","),
        },
      },
      timeout,
    );
    const allowOrigin = response.headers.get("access-control-allow-origin");
    const allowHeaderTokens = (
      response.headers.get("access-control-allow-headers") || ""
    )
      .toLowerCase()
      .split(",")
      .map((token) => token.trim())
      .filter(Boolean);
    const okOrigin = allowOrigin === "*" || allowOrigin === origin;
    const okHeaders =
      allowHeaderTokens.includes("*") ||
      requestedHeaders.every((header) =>
        allowHeaderTokens.includes(header.toLowerCase()),
      );
    return {
      status: response.status,
      allowOrigin: allowOrigin || "",
      ok: response.status >= 200 && response.status < 400 && okOrigin && okHeaders,
    };
  } catch (error) {
    return { status: 0, allowOrigin: "", ok: false, error: String(error) };
  }
}

function parseRpcPayload(text, contentType) {
  if (!text.trim()) return [];
  if (contentType.includes("text/event-stream")) {
    const events = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      try {
        events.push(JSON.parse(raw));
      } catch {
        // Ignore a non-JSON event; the RPC result is what matters.
      }
    }
    return events;
  }
  try {
    return [JSON.parse(text)];
  } catch {
    return [];
  }
}

async function rpc(url, message, { origin, timeout, sessionId, authorization }) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Origin: origin,
  };
  if (authorization) headers.Authorization = authorization;
  if (sessionId) headers["mcp-session-id"] = sessionId;
  const { response, text } = await request(
    url,
    { method: "POST", headers, body: JSON.stringify(message) },
    timeout,
  );
  return {
    response,
    messages: parseRpcPayload(text, response.headers.get("content-type") || ""),
    text,
  };
}

/** A credential-gated entry is usable when the challenge itself carries CORS. */
export function isUsable(result) {
  if (!result.cors) return false;
  if (result.auth === "none") return result.status === "ok";
  return result.status === "ok" || result.status === "auth-required";
}

/**
 * Probes one server.
 * `entry` needs `id`, `name`, `url`, `auth` and optionally `file`.
 */
export async function probeServer(entry, options = {}) {
  const origin = options.origin || DEFAULT_ORIGIN;
  const timeout = options.timeout || DEFAULT_TIMEOUT_MS;
  const needsCredential = entry.auth && entry.auth !== "none";
  // No fake credential is sent: the challenge must carry CORS on its own.
  // The preflight still asks for Authorization, because a configured key will
  // be sent by the browser and the server has to allow that header.
  const baseHeaders = ["content-type"];
  if (needsCredential) baseHeaders.push("authorization");
  const started = Date.now();
  const result = {
    id: entry.id,
    name: entry.name,
    file: entry.file || "",
    auth: entry.auth || "none",
    url: entry.url,
    status: "failed",
    httpStatus: 0,
    cors: false,
    preflight: null,
    serverName: "",
    protocolVersion: "",
    toolCount: null,
    wwwAuthenticate: "",
    error: "",
    durationMs: 0,
  };

  const pre = await preflight(entry.url, origin, timeout, baseHeaders);
  result.preflight = pre;
  result.cors = pre.ok;

  try {
    const init = await rpc(
      entry.url,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: CLIENT_INFO,
        },
      },
      { origin, timeout },
    );
    result.httpStatus = init.response.status;
    result.wwwAuthenticate = init.response.headers.get("www-authenticate") || "";
    // The browser needs the header on the preflight *and* on the real response.
    result.cors = pre.ok && corsAllows(init.response, origin);

    if (init.response.status === 401 || init.response.status === 403) {
      result.status = result.cors ? "auth-required" : "failed";
      if (!result.cors) {
        result.error = "no CORS header on the auth challenge";
      }
      return finish(result, started);
    }
    if (!init.response.ok) {
      result.error = `initialize answered HTTP ${init.response.status}`;
      return finish(result, started);
    }

    const answer = init.messages.find(
      (message) => message?.id === 1 && (message.result || message.error),
    );
    if (!answer?.result) {
      result.error = answer?.error?.message || "initialize returned no JSON-RPC result";
      return finish(result, started);
    }

    result.serverName = answer.result.serverInfo?.name || "";
    result.protocolVersion = answer.result.protocolVersion || "";
    const sessionId = init.response.headers.get("mcp-session-id") || "";

    // The follow-up requests carry the protocol header (2025-06-18) and, when
    // the server opened a session, its id. Their preflight must allow both.
    const followHeaders = ["content-type"];
    if (needsCredential) followHeaders.push("authorization");
    if (/^2025-06-18/.test(result.protocolVersion)) {
      followHeaders.push("mcp-protocol-version");
    }
    if (sessionId) followHeaders.push("mcp-session-id");
    if (followHeaders.length > baseHeaders.length) {
      const follow = await preflight(entry.url, origin, timeout, followHeaders);
      result.cors = result.cors && follow.ok;
      result.preflight = follow;
      if (!follow.ok) {
        result.status = "failed";
        result.error = `preflight does not allow ${followHeaders.join(", ")}`;
        return finish(result, started);
      }
    }

    // Required by the protocol; a server that rejects it can still list tools.
    await rpc(
      entry.url,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { origin, timeout, sessionId },
    ).catch(() => {});

    let toolCount = 0;
    let cursor = undefined;
    for (let page = 0; page < 20; page += 1) {
      const listed = await rpc(
        entry.url,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          ...(cursor ? { params: { cursor } } : {}),
        },
        { origin, timeout, sessionId },
      );
      if (!listed.response.ok) break;
      const listAnswer = listed.messages.find(
        (message) => message?.id === 2 && (message.result || message.error),
      );
      if (!listAnswer?.result?.tools) break;
      toolCount += listAnswer.result.tools.length;
      cursor = listAnswer.result.nextCursor;
      if (!cursor) break;
    }
    result.toolCount = toolCount;
    result.status = "ok";
    return finish(result, started);
  } catch (error) {
    result.error =
      error?.name === "AbortError"
        ? `no answer within ${timeout} ms`
        : String(error?.message || error);
    return finish(result, started);
  }
}

function finish(result, started) {
  result.durationMs = Date.now() - started;
  return result;
}
