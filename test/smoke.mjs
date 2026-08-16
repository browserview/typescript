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
    segments: [
      { start_ms: 1000, offset_ms: 0, duration_ms: 400 },
      { start_ms: 1600, offset_ms: 400, duration_ms: 600 },
    ],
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
// Video segments pass through untouched.
assert.deepEqual(replay.video.segments, READY_REPLAY.video.segments);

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

// A live session that was never recorded fast-fails instead of polling out
// the full timeout.
replayPolls = 0;
handler = () => {
  replayPolls++;
  return json({ detail: "session is not being recorded" }, 404);
};
await assert.rejects(
  () => recorder.sessions.waitForReplay("x", { intervalMs: 1, timeoutMs: 5000 }),
  (err) =>
    err instanceof BrowserViewError &&
    err.status === 404 &&
    /record: true/.test(err.message),
);
assert.equal(replayPolls, 1); // failed on the first poll

// ...but a finalizing 404 ("replay not found") still polls.
replayPolls = 0;
handler = () => {
  replayPolls++;
  if (replayPolls === 1) return json({ detail: "replay not found — if the session just ended it may still be finalizing; retry in a few seconds" }, 404);
  return json(READY_REPLAY);
};
const finalized = await recorder.sessions.waitForReplay("3f9c62d81b4a", {
  intervalMs: 1,
  timeoutMs: 5000,
});
assert.equal(finalized.status, "ready");
assert.equal(replayPolls, 2);


// ---------------------------------------------------------------------------
// P2 knobs: create body mapping (camelCase -> snake_case)
// ---------------------------------------------------------------------------
calls = [];
handler = () => json(SESSION, 201);
const bv2 = new BrowserView({ apiKey: "bv_live_abc123", baseUrl: "https://fake.test" });
await bv2.sessions.create({
  startUrl: "about:blank",
  stealth: true,
  downloads: true,
  userAgent: "UA/1.0",
  locale: "en-GB",
  timezone: "America/New_York",
  geolocation: { lat: 40.7, lon: -74.0 },
  proxy: { server: "http://p:8080", username: "u", password: "s" },
  contextId: "login-1",
  solveCaptchas: true,
  metadata: { job: "x" },
  maxLifetimeSeconds: 600,
});
assert.deepEqual(JSON.parse(calls[0].init.body), {
  start_url: "about:blank",
  stealth: true,
  downloads: true,
  user_agent: "UA/1.0",
  locale: "en-GB",
  timezone: "America/New_York",
  geolocation: { lat: 40.7, lon: -74.0 },
  proxy: { server: "http://p:8080", username: "u", password: "s" },
  context_id: "login-1",
  solve_captchas: true,
  metadata: { job: "x" },
  max_lifetime_seconds: 600,
});

// config/metadata pass-through on get
handler = () => json({ ...SESSION, config: { stealth: true }, metadata: { job: "x" } });
const cfgSession = await bv2.sessions.get(SESSION.id);
assert.deepEqual(cfgSession.config, { stealth: true });
assert.deepEqual(cfgSession.metadata, { job: "x" });

// list with a metadata filter
calls = [];
handler = () => json([]);
await bv2.sessions.list({ metadata: { job: "x" } });
assert.equal(calls[0].url, "https://fake.test/sessions?metadata.job=x");

// ---------------------------------------------------------------------------
// screenshot: raw bytes with query params
// ---------------------------------------------------------------------------
calls = [];
handler = () =>
  new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/webp" } });
const shot = await bv2.sessions.screenshot(SESSION.id, { format: "webp", quality: 70 });
assert.equal(calls[0].url, "https://fake.test/sessions/3f9c62d81b4a/screenshot?format=webp&quality=70");
assert.deepEqual([...shot], [1, 2, 3]);

// ---------------------------------------------------------------------------
// downloads: list, fetch bytes, multipart upload
// ---------------------------------------------------------------------------
calls = [];
handler = () => json({ session_id: SESSION.id, files: [{ name: "a.pdf", size_bytes: 3, modified_ms: 1 }] });
const files = await bv2.sessions.listDownloads(SESSION.id);
assert.equal(files.length, 1);
assert.equal(files[0].name, "a.pdf");

handler = () => new Response(new Uint8Array([9, 9]), { status: 200 });
const fileBytes = await bv2.sessions.downloadFile(SESSION.id, "a.pdf");
assert.deepEqual([...fileBytes], [9, 9]);

calls = [];
handler = () => json({ name: "in.csv", path: "/downloads/in.csv", size_bytes: 9 }, 201);
const uploaded = await bv2.sessions.uploadFile(SESSION.id, new Uint8Array([99]), "in.csv");
assert.equal(uploaded.path, "/downloads/in.csv");
assert.ok(calls[0].init.body instanceof FormData);
assert.equal(calls[0].init.headers["Content-Type"], undefined); // boundary set by fetch

// ---------------------------------------------------------------------------
// captcha: token round-trip and 501-disabled error
// ---------------------------------------------------------------------------
calls = [];
handler = () => json({ token: "solved", type: "turnstile" });
const capToken = await bv2.sessions.solveCaptcha(SESSION.id, {
  type: "turnstile",
  sitekey: "0xKEY",
  url: "https://target.example",
});
assert.equal(capToken, "solved");
assert.deepEqual(JSON.parse(calls[0].init.body), {
  type: "turnstile",
  sitekey: "0xKEY",
  url: "https://target.example",
});

handler = () => json({ detail: "captcha solving is not enabled" }, 501);
await assert.rejects(
  bv2.sessions.solveCaptcha(SESSION.id, { type: "turnstile", sitekey: "k", url: "https://x" }),
  (err) => err instanceof BrowserViewError && err.status === 501,
);

// ---------------------------------------------------------------------------
// hosted agent: create({agent}), send/run over SSE, status/events/interrupt/
// reset, models, error mapping, 202 fallback, reconnect-free semantics
// ---------------------------------------------------------------------------
const bva = new BrowserView({ apiKey: "bv_live_abc123", baseUrl: "https://fake.test", maxRetries: 1 });

// create: agent boolean and object forms map to snake_case
calls = [];
handler = () => json(SESSION, 201);
await bva.sessions.create({ agent: true });
assert.deepEqual(JSON.parse(calls[0].init.body), { agent: true });
calls = [];
await bva.sessions.create({
  agent: { model: "claude-sonnet-5", effort: "low", maxSteps: 12, allowedDomains: ["example.com"] },
});
assert.deepEqual(JSON.parse(calls[0].init.body), {
  agent: { model: "claude-sonnet-5", effort: "low", max_steps: 12, allowed_domains: ["example.com"] },
});

// mintToken accepts the agent scope
calls = [];
handler = () => json({ token: "agt", scope: "agent", ttl_seconds: 86400 });
const agentTok = await bva.sessions.mintToken(SESSION.id, { scope: "agent", ttlSeconds: 86400 });
assert.equal(agentTok.scope, "agent");
assert.deepEqual(JSON.parse(calls[0].init.body), { scope: "agent", ttl_seconds: 86400 });

// An SSE Response whose body arrives in the given chunks (strings).
const sse = (chunks, status = 200) => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
};
const frame = (event) => `event: ${event.type}\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;

const T = "t_1";
const turnEvents = [
  { seq: 1, ts: 1, type: "status", state: "idle" },
  { seq: 2, ts: 2, type: "turn.start", turn_id: T, message_id: "m1", model: "claude-sonnet-5", effort: "medium" },
  { seq: 3, ts: 3, type: "reasoning.delta", turn_id: T, text: "Looking at " },
  { seq: 4, ts: 4, type: "reasoning.delta", turn_id: T, text: "the page." },
  { seq: 5, ts: 5, type: "reasoning.end", turn_id: T },
  { seq: 6, ts: 6, type: "step.start", turn_id: T, step_id: "s1", index: 0, action: { kind: "click", id: 3 }, description: "Click 'new'" },
  { seq: 7, ts: 7, type: "step.end", turn_id: T, step_id: "s1", ok: true, duration_ms: 120, url: "https://x/new" },
  { seq: 8, ts: 8, type: "usage", turn_id: T, model: "claude-sonnet-5", provider: "anthropic", input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.001, turn_cost_usd: 0.001, conversation_cost_usd: 0.001 },
  { seq: 9, ts: 9, type: "text.delta", turn_id: T, text: "Done: " },
  { seq: 10, ts: 10, type: "text.delta", turn_id: T, text: "top story is X" },
  { seq: 11, ts: 11, type: "turn.end", turn_id: T, stop_reason: "end_turn", success: true, answer: "Top story is X", steps: 1, cost_usd: 0.001, duration_ms: 900, usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0 }, llm_calls: 2, model: "claude-sonnet-5", provider: "anthropic", started_at_ms: 1, ended_at_ms: 901 },
  { seq: 12, ts: 12, type: "status", state: "idle" }, // must NOT be yielded: stream ends at turn.end
];
// Split the wire bytes across awkward chunk boundaries, add a heartbeat,
// a CRLF-terminated frame and a multi-line data payload.
let wire = frame(turnEvents[0]) + ": ping\n\n" + frame(turnEvents[1]);
wire += "event: reasoning.delta\r\nid: 3\r\ndata: " + JSON.stringify(turnEvents[2]) + "\r\n\r\n";
for (const e of turnEvents.slice(3, 9)) wire += frame(e);
// multi-line data: one JSON payload split over two `data:` lines. The parser
// rejoins them with "\n", so the split MUST land where a newline is valid JSON
// whitespace — here, just after the top-level comma that follows "seq". (A
// split mid-token injects a newline into the token and is unparseable; that
// case is covered separately below.)
const e9 = JSON.stringify(turnEvents[9]);
const e9Cut = e9.indexOf(",") + 1;
wire += `data: ${e9.slice(0, e9Cut)}\ndata:${e9.slice(e9Cut)}\n\n`;
wire += frame(turnEvents[10]) + frame(turnEvents[11]);
const chunks = [];
for (let i = 0; i < wire.length; i += 37) chunks.push(wire.slice(i, i + 37));

calls = [];
handler = () => sse(chunks);
const received = [];
for await (const event of bva.sessions.agent(SESSION.id).send("open the top story", { effort: "low", maxSteps: 5, budgetCredits: 40 })) {
  received.push(event);
}
assert.equal(calls[0].url, "https://fake.test/sessions/3f9c62d81b4a/agent/messages");
assert.equal(calls[0].init.method, "POST");
assert.equal(calls[0].init.headers.Accept, "text/event-stream");
assert.equal(calls[0].init.headers.Authorization, "Bearer bv_live_abc123");
assert.deepEqual(JSON.parse(calls[0].init.body), {
  content: "open the top story",
  effort: "low",
  max_steps: 5,
  budget_credits: 40,
});
assert.equal(received.length, 11, "all events up to and including turn.end");
assert.deepEqual(received.map((e) => e.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
assert.equal(received[2].text, "Looking at ");
assert.deepEqual(received[9], turnEvents[9]); // the multi-line data payload
assert.equal(received[10].type, "turn.end");

// run(): collects the turn
handler = () => sse(chunks);
const result = await bva.sessions.agent(SESSION.id).run("open the top story");
assert.equal(result.turn_id, T);
assert.equal(result.stop_reason, "end_turn");
assert.equal(result.success, true);
assert.equal(result.answer, "Top story is X");
assert.equal(result.reasoning, "Looking at the page.");
assert.equal(result.steps, 1);
assert.equal(result.events.length, 11);
assert.equal(result.usage.input_tokens, 10);

// needs_input: run() resolves with the question
const askEvents = [
  turnEvents[1],
  { seq: 3, ts: 3, type: "ask_user", turn_id: T, question: "Which account?", options: ["work", "home"] },
  { ...turnEvents[10], stop_reason: "needs_input", success: null, answer: null },
];
handler = () => sse(askEvents.map(frame));
const asked = await bva.sessions.agent(SESSION.id).run("log in");
assert.equal(asked.stop_reason, "needs_input");
assert.deepEqual(asked.question, { question: "Which account?", options: ["work", "home"] });

// reply(): POSTs to /agent/reply
calls = [];
handler = () => sse([frame(turnEvents[1]), frame(turnEvents[10])]);
const replied = await bva.sessions.agent(SESSION.id).replyAndWait("work");
assert.equal(calls[0].url, "https://fake.test/sessions/3f9c62d81b4a/agent/reply");
assert.deepEqual(JSON.parse(calls[0].init.body), { content: "work" });
assert.equal(replied.stop_reason, "end_turn");

// stop_reason error → run() throws
handler = () => sse([frame(turnEvents[1]), frame({ ...turnEvents[10], stop_reason: "error", error: "provider down" })]);
await assert.rejects(
  bva.sessions.agent(SESSION.id).run("x"),
  (err) => err instanceof BrowserViewError && /provider down/.test(err.message),
);

// stream ends without turn.end (only an error event) → run() throws with the error message
handler = () => sse([frame(turnEvents[1]), frame({ seq: 3, ts: 3, type: "error", turn_id: T, code: "refusal", message: "declined", retryable: false })]);
await assert.rejects(
  bva.sessions.agent(SESSION.id).run("x"),
  (err) => err instanceof BrowserViewError && /declined/.test(err.message) && err.status === 0,
);

// HTTP error before the stream: 402 with deny_reason detail maps to BrowserViewError
handler = () => json({ detail: "insufficient credits", deny_reason: "credits_exhausted" }, 402);
await assert.rejects(
  bva.sessions.agent(SESSION.id).run("x"),
  (err) => err instanceof BrowserViewError && err.status === 402 && err.message === "insufficient credits",
);

// 202 accepted (no stream) → tails /agent/events?after=seq-1&turn=...&follow=1
calls = [];
handler = (url) =>
  url.includes("/agent/events")
    ? sse([frame(turnEvents[1]), frame(turnEvents[10])])
    : json({ turn_id: T, seq: 2, steering: false }, 202);
const tailed = await bva.sessions.agent(SESSION.id).run("x");
assert.equal(tailed.stop_reason, "end_turn");
assert.equal(calls.length, 2);
assert.equal(calls[1].url, "https://fake.test/sessions/3f9c62d81b4a/agent/events?after=1&turn=t_1&follow=1");
assert.equal(calls[1].init.method, "GET");

// status / events / interrupt / reset / models
calls = [];
handler = () => json({ status: "idle", model: "claude-sonnet-5", turn_count: 2, last_seq: 42 });
const st = await bva.sessions.agent(SESSION.id).status();
assert.equal(calls[0].url, "https://fake.test/sessions/3f9c62d81b4a/agent");
assert.equal(st.status, "idle");
assert.equal(st.last_seq, 42);

calls = [];
handler = () => json({ events: [turnEvents[1]], last_seq: 2 });
const evs = await bva.sessions.agent(SESSION.id).events({ after: 1 });
assert.equal(calls[0].url, "https://fake.test/sessions/3f9c62d81b4a/agent/events?after=1");
assert.equal(evs.length, 1);

calls = [];
handler = () => json({ ok: true, state: "idle" });
const intr = await bva.sessions.agent(SESSION.id).interrupt();
assert.equal(calls[0].url, "https://fake.test/sessions/3f9c62d81b4a/agent/interrupt");
assert.equal(calls[0].init.method, "POST");
assert.equal(intr.ok, true);

calls = [];
handler = () => new Response(null, { status: 204 });
await bva.sessions.agent(SESSION.id).reset();
assert.equal(calls[0].init.method, "DELETE");
assert.equal(calls[0].url, "https://fake.test/sessions/3f9c62d81b4a/agent");

calls = [];
handler = () => json({ default: "claude-sonnet-5", models: [{ id: "claude-sonnet-5", provider: "anthropic", display: "Claude Sonnet 5", pricing: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: { vision: true }, available: true }] });
const models = await bva.agentModels();
assert.equal(calls[0].url, "https://fake.test/agent/models");
assert.equal(models.default, "claude-sonnet-5");
assert.equal(models.models[0].provider, "anthropic");

// stream(): live tail with turn filter ends at turn.end
calls = [];
handler = () => sse([frame(turnEvents[1]), frame(turnEvents[10]), frame(turnEvents[11])]);
const tail = [];
for await (const e of bva.sessions.agent(SESSION.id).stream({ after: 1, turn: T })) tail.push(e);
assert.deepEqual(tail.map((e) => e.type), ["turn.start", "turn.end"]);
assert.equal(calls[0].url, "https://fake.test/sessions/3f9c62d81b4a/agent/events?after=1&turn=t_1&follow=1");

// non-SSE 200 for a stream call is an error, not a hang
handler = () => json({ nope: true });
await assert.rejects(
  bva.sessions.agent(SESSION.id).run("x"),
  (err) => err instanceof BrowserViewError && /text\/event-stream/.test(err.message),
);

// An unparseable payload is fatal, not a transport blip: it must surface on
// the first attempt rather than being retried (reconnecting refetches the same
// bytes). Regression test — this used to reconnect forever.
calls = [];
handler = () => sse([frame(turnEvents[1]), `data: {"seq":3,"ty\ndata:pe":"broken"}\n\n`]);
await assert.rejects(
  bva.sessions.agent(SESSION.id).run("x"),
  (err) => err instanceof BrowserViewError && /malformed event stream payload/.test(err.message),
);
assert.equal(calls.length, 1, "a malformed frame must not be retried");

// A stream that dies at the same seq every time makes no progress, so the
// retry budget must run out. Regression test for the reset-on-every-event
// bug, which made the budget unreachable and looped forever.
calls = [];
const bvr = new BrowserView({ apiKey: "bv_live_abc123", baseUrl: "https://fake.test", maxRetries: 2 });
handler = () => sse([frame(turnEvents[1])]); // turn.start, then EOF — never turn.end
await assert.rejects(
  bvr.sessions.agent(SESSION.id).run("x"),
  (err) => err instanceof BrowserViewError,
);
assert.ok(calls.length <= 5, `bounded reconnects, got ${calls.length}`);

// ---------------------------------------------------------------------------
// missing API key throws early
// ---------------------------------------------------------------------------
delete process.env.BROWSERVIEW_API_KEY;
assert.throws(() => new BrowserView(), /missing API key/);

console.log("smoke test passed");
