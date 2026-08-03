// Offline smoke test: exercises the client against a stubbed fetch.
import assert from "node:assert/strict";
import { BrowserView, BrowserViewError } from "../dist/index.js";

const SESSION = {
  id: "3f9c62d81b4a",
  status: "running",
  health: "healthy",
  start_url: "about:blank",
  width: 1280,
  height: 800,
  created_at: "2026-07-29T00:00:00Z",
  owner: "usr_123",
  mem_limit_bytes: 1342177280,
  viewer_url: "/sessions/3f9c62d81b4a/viewer?token=ctl",
  watch_url: "/sessions/3f9c62d81b4a/viewer?token=view",
  cdp_url: "/sessions/3f9c62d81b4a/cdp",
  cdp_token: "cdp-token",
  token_ttl_seconds: 3600,
};

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

let calls = [];
let handler = null;

globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), init });
  return handler(String(url), init);
};

// ---------------------------------------------------------------------------
// create: auth header, body shape (no `wait` unless set), absolute URLs,
// new-field pass-through
// ---------------------------------------------------------------------------
handler = () => json(SESSION, 201);
const bv = new BrowserView({ apiKey: "bv_live_abc123", baseUrl: "https://fake.test" });

const session = await bv.sessions.create({ startUrl: "https://example.com" });
assert.equal(calls[0].url, "https://fake.test/sessions");
assert.equal(calls[0].init.method, "POST");
assert.equal(calls[0].init.headers.Authorization, "Bearer bv_live_abc123");
assert.deepEqual(JSON.parse(calls[0].init.body), { start_url: "https://example.com" }); // no `wait`
assert.equal(session.id, "3f9c62d81b4a");
assert.equal(session.mem_limit_bytes, 1342177280);
assert.equal(session.viewer_url, "https://fake.test/sessions/3f9c62d81b4a/viewer?token=ctl");
assert.equal(session.watch_url, "https://fake.test/sessions/3f9c62d81b4a/viewer?token=view");
assert.equal(session.cdp_url, "https://fake.test/sessions/3f9c62d81b4a/cdp");

// `wait` is sent when the caller sets it
calls = [];
await bv.sessions.create({ wait: false });
assert.deepEqual(JSON.parse(calls[0].init.body), { wait: false });

// ---------------------------------------------------------------------------
// get: restarts / degraded pass-through (including restarts: null)
// ---------------------------------------------------------------------------
calls = [];
handler = () => json({ ...SESSION, restarts: 2, degraded: true });
let got = await bv.sessions.get(SESSION.id);
assert.equal(calls[0].url, "https://fake.test/sessions/3f9c62d81b4a");
assert.equal(got.restarts, 2);
assert.equal(got.degraded, true);

handler = () => json({ ...SESSION, restarts: null, degraded: false });
got = await bv.sessions.get(SESSION.id);
assert.equal(got.restarts, null);
assert.equal(got.degraded, false);

// ---------------------------------------------------------------------------
// list: bare array without URLs passes through; a relative URL, if ever
// present, is absolutized
// ---------------------------------------------------------------------------
const { viewer_url, watch_url, cdp_url, cdp_token, token_ttl_seconds, ...bare } = SESSION;
handler = () => json([bare, { ...bare, id: "aaaabbbbcccc", viewer_url: "/sessions/aaaabbbbcccc/viewer?token=x" }]);
const listed = await bv.sessions.list();
assert.equal(listed.length, 2);
assert.equal(listed[0].viewer_url, undefined);
assert.equal(listed[0].mem_limit_bytes, 1342177280);
assert.equal(listed[1].viewer_url, "https://fake.test/sessions/aaaabbbbcccc/viewer?token=x");

// ---------------------------------------------------------------------------
// destroy: 204 handled
// ---------------------------------------------------------------------------
calls = [];
handler = () => new Response(null, { status: 204 });
await bv.sessions.destroy(SESSION.id);
assert.equal(calls[0].init.method, "DELETE");

// ---------------------------------------------------------------------------
// errors: typed, with status + retryAfter (retries disabled)
// ---------------------------------------------------------------------------
const noRetry = new BrowserView({
  apiKey: "bv_live_abc123",
  baseUrl: "https://fake.test",
  maxRetries: 0,
});
handler = () => json({ detail: "rate limited" }, 429, { "retry-after": "7" });
await assert.rejects(
  () => noRetry.sessions.list(),
  (err) =>
    err instanceof BrowserViewError &&
    err.status === 429 &&
    err.retryAfter === 7 &&
    err.message === "rate limited",
);

// ---------------------------------------------------------------------------
// retry: 429 then success (Retry-After: 0 keeps the test fast); also verifies
// POST /sessions is retried on 429
// ---------------------------------------------------------------------------
calls = [];
let attempt = 0;
handler = () => {
  attempt += 1;
  if (attempt < 3) return json({ detail: "at capacity" }, 429, { "retry-after": "0" });
  return json(SESSION, 201);
};
const retried = await bv.sessions.create({});
assert.equal(attempt, 3);
assert.equal(calls.length, 3);
assert.equal(retried.id, SESSION.id);

// retries exhausted: error from the final attempt surfaces
attempt = 0;
handler = () => {
  attempt += 1;
  return json({ detail: "still busy" }, 503, { "retry-after": "0" });
};
await assert.rejects(
  () => bv.sessions.list(),
  (err) => err instanceof BrowserViewError && err.status === 503 && attempt === 4, // 1 try + 3 retries
);

// non-retryable status is not retried
attempt = 0;
handler = () => {
  attempt += 1;
  return json({ detail: "not found" }, 404);
};
await assert.rejects(
  () => bv.sessions.get("nope"),
  (err) => err instanceof BrowserViewError && err.status === 404,
);
assert.equal(attempt, 1);

// ---------------------------------------------------------------------------
// timeout: request aborts via AbortSignal and surfaces a BrowserViewError
// ---------------------------------------------------------------------------
const timingOut = new BrowserView({
  apiKey: "k",
  baseUrl: "https://fake.test",
  timeoutMs: 25,
  maxRetries: 0,
});
handler = (url, init) =>
  new Promise((resolve, reject) => {
    init.signal.addEventListener("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
    );
  });
await assert.rejects(
  () => timingOut.sessions.list(),
  (err) =>
    err instanceof BrowserViewError && err.status === 0 && /timed out after 25ms/.test(err.message),
);

// network errors: retried for GET, then surfaced
attempt = 0;
const netRetry = new BrowserView({
  apiKey: "k",
  baseUrl: "https://fake.test",
  maxRetries: 1,
  timeoutMs: 25,
});
handler = (url, init) => {
  attempt += 1;
  return new Promise((resolve, reject) => {
    init.signal.addEventListener("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
    );
  });
};
await assert.rejects(
  () => netRetry.sessions.list(),
  (err) => err instanceof BrowserViewError && err.status === 0,
);
assert.equal(attempt, 2); // 1 try + 1 retry

// ---------------------------------------------------------------------------
// non-JSON 200: clear BrowserViewError instead of a raw SyntaxError
// ---------------------------------------------------------------------------
handler = () => new Response("<html>oops</html>", { status: 200, headers: { "content-type": "text/html" } });
await assert.rejects(
  () => bv.sessions.list(),
  (err) =>
    err instanceof BrowserViewError &&
    err.status === 200 &&
    /expected a JSON response/.test(err.message),
);

// ---------------------------------------------------------------------------
// base URL resolution: env var used when no option given; default otherwise
// ---------------------------------------------------------------------------
calls = [];
process.env.BROWSERVIEW_BASE_URL = "https://env.test/";
handler = () => json([]);
const fromEnv = new BrowserView({ apiKey: "k" });
await fromEnv.sessions.list();
assert.equal(calls[0].url, "https://env.test/sessions");

delete process.env.BROWSERVIEW_BASE_URL;
calls = [];
const fromDefault = new BrowserView({ apiKey: "k" });
await fromDefault.sessions.list();
assert.equal(calls[0].url, "https://sessions.browserview.io/sessions");

// explicit option beats env var
process.env.BROWSERVIEW_BASE_URL = "https://env.test";
calls = [];
const explicit = new BrowserView({ apiKey: "k", baseUrl: "https://opt.test" });
await explicit.sessions.list();
assert.equal(calls[0].url, "https://opt.test/sessions");
delete process.env.BROWSERVIEW_BASE_URL;

// ---------------------------------------------------------------------------
// replay: record flag on create, manifest URL absolutizing, waitForReplay
// polls through 404 (finalizing) and "recording" to "ready"
// ---------------------------------------------------------------------------
const READY_REPLAY = {
  status: "ready",
  session_id: "3f9c62d81b4a",
  started_at_ms: 1000,
  ended_at_ms: 2000,
  video: {
    url: "/sessions/3f9c62d81b4a/replay/files/video.webm?token=r",
    format: "webm",
    codec: "vp8",
    start_time_ms: 1000,
    duration_ms: 1000,
    size_bytes: 42,
  },
  page_count: 0,
  pages: [],
  events: {
    console: {
      url: "https://bucket.s3.test/console.jsonl.gz?sig=1",
      count: 2,
      size_bytes: 10,
    },
  },
  urls_expire_at_ms: 999999,
};

calls = [];
handler = () => json(SESSION, 201);
const recorder = new BrowserView({ apiKey: "k", baseUrl: "https://fake.test" });
await recorder.sessions.create({ record: true });
assert.deepEqual(JSON.parse(calls[0].init.body), { record: true });

handler = () => json(READY_REPLAY);
const replay = await recorder.sessions.replay("3f9c62d81b4a");
assert.equal(
  replay.video.url,
  "https://fake.test/sessions/3f9c62d81b4a/replay/files/video.webm?token=r",
);
// Absolute presigned URLs are left alone.
assert.equal(replay.events.console.url, "https://bucket.s3.test/console.jsonl.gz?sig=1");

let replayPolls = 0;
handler = () => {
  replayPolls++;
  if (replayPolls === 1) return json({ status: "recording", session_id: "x" });
  if (replayPolls === 2) return json({ detail: "replay not found" }, 404);
  return json(READY_REPLAY);
};
const waited = await recorder.sessions.waitForReplay("3f9c62d81b4a", {
  intervalMs: 1,
  timeoutMs: 5000,
});
assert.equal(waited.status, "ready");
assert.equal(replayPolls, 3);

// Non-404 errors surface immediately.
handler = () => json({ detail: "nope" }, 403);
await assert.rejects(
  () => recorder.sessions.waitForReplay("x", { intervalMs: 1, timeoutMs: 50 }),
  (err) => err instanceof BrowserViewError && err.status === 403,
);

// ---------------------------------------------------------------------------
// missing API key throws early
// ---------------------------------------------------------------------------
delete process.env.BROWSERVIEW_API_KEY;
assert.throws(() => new BrowserView(), /missing API key/);

console.log("smoke test passed");
