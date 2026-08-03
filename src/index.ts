/**
 * Official TypeScript client for the browserview.io API.
 *
 * browserview.io provides disposable cloud Chromium sessions that humans can
 * watch and control in a live viewer while agents drive the same browser via
 * the Chrome DevTools Protocol.
 *
 * ```ts
 * import { BrowserView } from "@browserview/typescript";
 *
 * const bv = new BrowserView(); // reads BROWSERVIEW_API_KEY
 * const session = await bv.sessions.create({ startUrl: "https://example.com" });
 * console.log(session.viewer_url); // open in a browser to watch/control
 * ```
 */

const DEFAULT_BASE_URL = "https://sessions.browserview.io";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 3;
/** Cap for a single Retry-After-directed wait, in milliseconds. */
const MAX_RETRY_WAIT_MS = 30_000;

/** Scope of a session token. */
export type TokenScope = "view" | "control" | "cdp";

/**
 * A browser session.
 *
 * The URL and token fields are only present on responses from
 * `sessions.create()` and `sessions.get()`; `sessions.list()` omits them.
 * URL fields are returned relative by the server and absolutized against the
 * client's base URL. `restarts` and `degraded` are only present on
 * `sessions.get()` responses.
 */
export interface Session {
  /** Unique session id. */
  id: string;
  /** Lifecycle status, e.g. `"running"`. */
  status: string;
  /** Health of the underlying browser, e.g. `"healthy"` or `"unknown"`. */
  health: string;
  /** URL the browser was opened at. */
  start_url: string;
  /** Viewport width in pixels. */
  width: number;
  /** Viewport height in pixels. */
  height: number;
  /** ISO 8601 creation timestamp. */
  created_at: string;
  /** Id of the user the session belongs to. */
  owner: string;
  /** Container memory limit in bytes. */
  mem_limit_bytes?: number;
  /**
   * Number of times the in-session browser has restarted, or `null` when the
   * in-container status server is unreachable. Present on `get()` only.
   */
  restarts?: number | null;
  /** True when the browser has restarted at least once. Present on `get()` only. */
  degraded?: boolean;
  /** Absolute URL of the live viewer with control access. */
  viewer_url?: string;
  /** Absolute URL of the live viewer with view-only access. */
  watch_url?: string;
  /** Absolute Chrome DevTools Protocol endpoint for this session. */
  cdp_url?: string;
  /** Token authorizing CDP connections; pass as `x-session-token` header or `?token=`. */
  cdp_token?: string;
  /** Lifetime of the embedded tokens, in seconds. */
  token_ttl_seconds?: number;
}

/** A freshly minted session token. */
export interface SessionToken {
  token: string;
  scope: TokenScope;
  ttl_seconds: number;
}

/** One page (main-frame navigation) in a replay's timeline. */
export interface ReplayPage {
  page_id: string;
  url: string;
  /** Absolute epoch milliseconds. */
  start_time_ms: number;
  end_time_ms: number;
}

/** One event stream (actions/console/network/errors) in a replay. */
export interface ReplayEventStream {
  /** Fetchable URL of the stream: newline-delimited JSON, each line with an epoch-ms `ts`. */
  url: string;
  count: number | null;
  size_bytes: number;
}

/**
 * A session replay manifest.
 *
 * `status` is `"recording"` while the session is still alive (all other
 * fields absent), and `"ready"` once artifacts are available. Artifact URLs
 * expire at `urls_expire_at_ms`; call `sessions.replay()` again for fresh
 * ones. Align any event with the video via
 * `(event.ts - video.start_time_ms) / 1000` seconds.
 */
export interface Replay {
  status: "recording" | "ready";
  session_id: string;
  start_url?: string;
  width?: number;
  height?: number;
  started_at_ms?: number;
  ended_at_ms?: number;
  /** Why the session ended: `"api"`, `"idle"`, `"lifetime"`, `"dead"`, ... */
  end_reason?: string;
  /** Recorded video, or null when no video was captured. */
  video?: {
    url: string;
    format: string;
    codec: string;
    start_time_ms: number;
    duration_ms: number;
    size_bytes: number;
  } | null;
  page_count?: number;
  pages?: ReplayPage[];
  events?: {
    actions?: ReplayEventStream;
    console?: ReplayEventStream;
    network?: ReplayEventStream;
    errors?: ReplayEventStream;
  };
  urls_expire_at_ms?: number;
}

/** Options for `sessions.waitForReplay()`. */
export interface WaitForReplayOptions {
  /** Give up after this long. Default 120000 (2 minutes). */
  timeoutMs?: number;
  /** Delay between polls. Default 5000. */
  intervalMs?: number;
}

/** Options for `sessions.create()`. */
export interface CreateSessionOptions {
  /** URL to open when the browser starts. Server default `"about:blank"`. */
  startUrl?: string;
  /** Viewport width in pixels (320–3840). Server default 1280. */
  width?: number;
  /** Viewport height in pixels (240–2160). Server default 800. */
  height?: number;
  /**
   * Block until the browser is ready (typically ~5s). Server default true.
   * Only sent when explicitly set.
   */
  wait?: boolean;
  /**
   * Record the session for replay: video plus action/console/network/error
   * streams, retrievable via `sessions.replay()` after the session ends.
   * Server default false.
   */
  record?: boolean;
}

/** Options for `sessions.mintToken()`. */
export interface MintTokenOptions {
  scope: TokenScope;
  /** Token lifetime in seconds (1..604800). Default 3600. */
  ttlSeconds?: number;
}

/** Options for the `BrowserView` client. */
export interface BrowserViewOptions {
  /**
   * API key, minted in the browserview.io console (`bv_live_...`).
   * Defaults to the `BROWSERVIEW_API_KEY` environment variable.
   */
  apiKey?: string;
  /**
   * API origin. Defaults to the `BROWSERVIEW_BASE_URL` environment variable,
   * falling back to `https://sessions.browserview.io`.
   */
  baseUrl?: string;
  /**
   * Maximum number of automatic retries after a failed attempt.
   * Default 3; set 0 to disable retries.
   */
  maxRetries?: number;
  /**
   * Per-attempt request timeout in milliseconds (enforced via AbortController).
   * Default 60000, sized to tolerate create-with-wait.
   */
  timeoutMs?: number;
}

/**
 * Error thrown for any failed API call.
 *
 * `status` is the HTTP status code, or 0 when no HTTP response was received
 * (e.g. the request timed out).
 */
export class BrowserViewError extends Error {
  /** HTTP status code, or 0 if no response was received. */
  readonly status: number;
  /** Seconds to wait before retrying, from the `Retry-After` header (any status). */
  readonly retryAfter?: number;

  constructor(message: string, status: number, retryAfter?: number) {
    super(message);
    this.name = "BrowserViewError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function readEnv(name: string): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } })
    .process;
  return typeof proc !== "undefined" ? proc.env?.[name] : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Client for the browserview.io API. */
export class BrowserView {
  /** Session lifecycle operations. */
  readonly sessions: Sessions;

  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #maxRetries: number;
  readonly #timeoutMs: number;

  constructor(options: BrowserViewOptions = {}) {
    const apiKey = options.apiKey ?? readEnv("BROWSERVIEW_API_KEY");
    if (!apiKey) {
      throw new Error(
        "browserview: missing API key. Pass { apiKey } or set BROWSERVIEW_API_KEY.",
      );
    }
    this.#apiKey = apiKey;
    const baseUrl = options.baseUrl ?? readEnv("BROWSERVIEW_BASE_URL") ?? DEFAULT_BASE_URL;
    this.#baseUrl = baseUrl.replace(/\/+$/, "");
    this.#maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.sessions = new Sessions(this);
  }

  /** @internal */
  async _request<T>(method: string, path: string, body?: unknown): Promise<T> {
    // 429/503 are retryable for every method: the server does not commit a
    // session create before returning them. Network errors (including
    // timeouts) are only retried for idempotent methods.
    const retryNetworkErrors = method === "GET" || method === "DELETE";

    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.#fetchOnce(method, path, body);
      } catch (err) {
        if (retryNetworkErrors && attempt < this.#maxRetries) {
          await sleep(this.#backoffMs(attempt));
          continue;
        }
        throw err;
      }

      if (!response.ok) {
        const error = await this.#toError(response, method, path);
        const retryable = response.status === 429 || response.status === 503;
        if (retryable && attempt < this.#maxRetries) {
          const waitMs =
            error.retryAfter !== undefined
              ? Math.min(Math.max(error.retryAfter, 0) * 1000, MAX_RETRY_WAIT_MS)
              : this.#backoffMs(attempt);
          await sleep(waitMs);
          continue;
        }
        throw error;
      }

      if (response.status === 204) return undefined as T;
      try {
        return (await response.json()) as T;
      } catch {
        throw new BrowserViewError(
          `browserview: expected a JSON response body but could not parse one ` +
            `(HTTP ${response.status} ${method} ${path})`,
          response.status,
        );
      }
    }
  }

  /** Exponential backoff: 1s, 2s, 4s, ... capped at MAX_RETRY_WAIT_MS. */
  #backoffMs(attempt: number): number {
    return Math.min(1000 * 2 ** attempt, MAX_RETRY_WAIT_MS);
  }

  async #fetchOnce(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const controller = new AbortController();
    const timer =
      this.#timeoutMs > 0
        ? setTimeout(() => controller.abort(), this.#timeoutMs)
        : undefined;
    try {
      return await fetch(this.#baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) {
        throw new BrowserViewError(
          `browserview: request timed out after ${this.#timeoutMs}ms (${method} ${path})`,
          0,
        );
      }
      throw err;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async #toError(response: Response, method: string, path: string): Promise<BrowserViewError> {
    let detail = `HTTP ${response.status} (${method} ${path})`;
    try {
      const payload = (await response.json()) as { detail?: unknown };
      if (typeof payload?.detail === "string") detail = payload.detail;
      else if (payload?.detail !== undefined) detail = JSON.stringify(payload.detail);
    } catch {
      // Non-JSON error body; keep the generic message.
    }
    const retryAfterHeader = response.headers.get("retry-after");
    const retryAfter =
      retryAfterHeader !== null && !Number.isNaN(Number(retryAfterHeader))
        ? Number(retryAfterHeader)
        : undefined;
    return new BrowserViewError(detail, response.status, retryAfter);
  }

  /** @internal Resolve an API-relative path to an absolute URL. */
  _resolveUrl(pathOrUrl: string): string {
    return new URL(pathOrUrl, this.#baseUrl + "/").toString();
  }
}

/** Session lifecycle operations, exposed as `client.sessions`. */
export class Sessions {
  readonly #client: BrowserView;

  constructor(client: BrowserView) {
    this.#client = client;
  }

  /**
   * Create a new browser session.
   *
   * The server waits until the browser is ready by default (typically ~5s);
   * pass `wait: false` to return immediately.
   */
  async create(options: CreateSessionOptions = {}): Promise<Session> {
    const body: Record<string, unknown> = {};
    if (options.startUrl !== undefined) body.start_url = options.startUrl;
    if (options.width !== undefined) body.width = options.width;
    if (options.height !== undefined) body.height = options.height;
    if (options.wait !== undefined) body.wait = options.wait;
    if (options.record !== undefined) body.record = options.record;
    const session = await this.#client._request<Session>("POST", "/sessions", body);
    return this.#withAbsoluteUrls(session);
  }

  /** List all sessions. URL and token fields are omitted; use `get()` for fresh ones. */
  async list(): Promise<Session[]> {
    const sessions = await this.#client._request<Session[]>("GET", "/sessions");
    return sessions.map((session) => this.#withAbsoluteUrls(session));
  }

  /**
   * Fetch a session by id, including fresh URLs and tokens plus the
   * `restarts` / `degraded` health fields.
   */
  async get(id: string): Promise<Session> {
    const session = await this.#client._request<Session>(
      "GET",
      `/sessions/${encodeURIComponent(id)}`,
    );
    return this.#withAbsoluteUrls(session);
  }

  /** Destroy a session and its browser. */
  async destroy(id: string): Promise<void> {
    await this.#client._request<void>("DELETE", `/sessions/${encodeURIComponent(id)}`);
  }

  /** Mint a new token for a session with the given scope. */
  async mintToken(id: string, options: MintTokenOptions): Promise<SessionToken> {
    return this.#client._request<SessionToken>(
      "POST",
      `/sessions/${encodeURIComponent(id)}/tokens`,
      { scope: options.scope, ttl_seconds: options.ttlSeconds ?? 3600 },
    );
  }

  /**
   * Fetch the replay manifest for a recorded session.
   *
   * Works after the session is destroyed. Returns `status: "recording"`
   * while the session is still alive; throws a 404 `BrowserViewError` while
   * the recording finalizes (typically <30s after the session ends — use
   * `waitForReplay()` to poll through that window).
   */
  async replay(id: string): Promise<Replay> {
    const replay = await this.#client._request<Replay>(
      "GET",
      `/sessions/${encodeURIComponent(id)}/replay`,
    );
    // Local-storage shards return API-relative artifact URLs; S3-backed
    // shards return absolute presigned ones. Absolutize uniformly.
    if (replay.video?.url) replay.video.url = this.#client._resolveUrl(replay.video.url);
    for (const stream of Object.values(replay.events ?? {})) {
      if (stream?.url) stream.url = this.#client._resolveUrl(stream.url);
    }
    return replay;
  }

  /**
   * Poll until a session's replay is ready and return its manifest.
   *
   * Polls through the live (`status: "recording"`) and finalizing (404)
   * states; throws `BrowserViewError` with status 0 on timeout, and
   * propagates any non-404 API error immediately.
   */
  async waitForReplay(id: string, options: WaitForReplayOptions = {}): Promise<Replay> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    const intervalMs = options.intervalMs ?? 5_000;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const replay = await this.replay(id);
        if (replay.status === "ready") return replay;
      } catch (err) {
        if (!(err instanceof BrowserViewError) || err.status !== 404) throw err;
      }
      if (Date.now() + intervalMs > deadline) {
        throw new BrowserViewError(
          `browserview: replay for session ${id} was not ready within ${timeoutMs}ms`,
          0,
        );
      }
      await sleep(intervalMs);
    }
  }

  #withAbsoluteUrls(session: Session): Session {
    for (const key of ["viewer_url", "watch_url", "cdp_url"] as const) {
      const value = session[key];
      if (value) session[key] = this.#client._resolveUrl(value);
    }
    return session;
  }
}
