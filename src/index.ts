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
const DEFAULT_TIMEOUT_MS = 90_000;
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
  /**
   * The applied per-session configuration (proxy/user_agent/locale/timezone/
   * geolocation/stealth/downloads/context_id/...), echoed back by the server
   * with proxy credentials redacted. Absent when none were set.
   */
  config?: Record<string, unknown>;
  /** Free-form searchable labels attached at create time. */
  metadata?: Record<string, string>;
}

/** Egress proxy for a session. */
export interface ProxyConfig {
  /** `scheme://host:port` — http, https, socks5, or socks4. */
  server: string;
  /** Proxy credentials, answered over CDP; never reach the browser's command line. */
  username?: string;
  password?: string;
  /** Comma-separated bypass list, e.g. `"*.internal,localhost"`. */
  bypass?: string;
}

/** Geolocation override for a session. */
export interface Geolocation {
  /** Latitude, -90..90. */
  lat: number;
  /** Longitude, -180..180. */
  lon: number;
  /** Accuracy in meters. */
  accuracy?: number;
}

/** One file in a downloads-enabled session's `/downloads` directory. */
export interface DownloadFileInfo {
  name: string;
  size_bytes: number;
  /** Last-modified time, epoch milliseconds. */
  modified_ms: number;
}

/** Result of `sessions.uploadFile()`. */
export interface UploadResult {
  name: string;
  /** The file's path inside the session container (for `DOM.setFileInputFiles`). */
  path: string;
  size_bytes: number;
}

/** Captcha challenge types accepted by `sessions.solveCaptcha()`. */
export type CaptchaType = "recaptcha_v2" | "recaptcha_v3" | "hcaptcha" | "turnstile";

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

/**
 * One raw recording segment inside a replay's merged video. A session
 * normally produces a single segment; an agent restart mid-session produces
 * several, concatenated in order.
 */
export interface ReplaySegment {
  /** When the segment started recording, absolute epoch milliseconds. */
  start_ms: number;
  /** Where the segment begins within the merged video, in milliseconds. */
  offset_ms: number;
  /** Segment length; covers `[offset_ms, offset_ms + duration_ms)` in the merged video. */
  duration_ms: number;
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
    /** Raw recording segments mapped into the merged video. */
    segments: ReplaySegment[];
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
  /** Auto-destroy the session after this many seconds (clamped to the plan/global caps). */
  maxLifetimeSeconds?: number;
  /** Egress through a proxy. */
  proxy?: ProxyConfig;
  /** Override the browser's User-Agent string. */
  userAgent?: string;
  /** e.g. `"en-US"` — sets `navigator.language` and `Accept-Language`. */
  locale?: string;
  /** IANA timezone name, e.g. `"America/New_York"`. */
  timezone?: string;
  /** Geolocation override. */
  geolocation?: Geolocation;
  /** Standard-tier anti-automation-detection tweaks. */
  stealth?: boolean;
  /**
   * Mount a writable, persisted `/downloads` directory and enable
   * `listDownloads()` / `downloadFile()` / `uploadFile()` for this session.
   */
  downloads?: boolean;
  /**
   * Owner-scoped persistent context — cookies from a previous session with
   * the same id are restored before you start driving, and archived back on
   * end, so a login carries across runs.
   */
  contextId?: string;
  /**
   * Record intent for captcha solving (the `solveCaptcha()` endpoint is
   * separately gated on a server-configured provider).
   */
  solveCaptchas?: boolean;
  /** `{key: value}` string labels, searchable via `sessions.list({ metadata })`. */
  metadata?: Record<string, string>;
}

/** Options for `sessions.list()`. */
export interface ListSessionsOptions {
  /** Only return sessions whose metadata labels contain every given pair. */
  metadata?: Record<string, string>;
}

/** Options for `sessions.screenshot()`. */
export interface ScreenshotOptions {
  /** Image format. Default `"png"`. */
  format?: "png" | "jpeg" | "webp";
  /** 1-100, for lossy formats. Default 80. */
  quality?: number;
}

/** Options for `sessions.solveCaptcha()`. */
export interface SolveCaptchaOptions {
  type: CaptchaType;
  /** The site key from the challenge on the page. */
  sitekey: string;
  /** The page URL hosting the challenge. */
  url: string;
  /** reCAPTCHA v3 action, when applicable. */
  action?: string;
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
   * Default 90000, sized to tolerate create-with-wait (which can block up to
   * ~60s server-side).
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

  /**
   * @internal Like `_request` but returns the raw response bytes (for
   * screenshots and file downloads). GET-only, so network errors retry.
   */
  async _requestBytes(path: string): Promise<Uint8Array> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.#fetchOnce("GET", path);
      } catch (err) {
        if (attempt < this.#maxRetries) {
          await sleep(this.#backoffMs(attempt));
          continue;
        }
        throw err;
      }
      if (!response.ok) {
        const error = await this.#toError(response, "GET", path);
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
      return new Uint8Array(await response.arrayBuffer());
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
    // FormData bodies set their own multipart Content-Type (with boundary).
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    if (body !== undefined && !isForm) headers["Content-Type"] = "application/json";

    const controller = new AbortController();
    const timer =
      this.#timeoutMs > 0
        ? setTimeout(() => controller.abort(), this.#timeoutMs)
        : undefined;
    try {
      return await fetch(this.#baseUrl + path, {
        method,
        headers,
        body:
          body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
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

  /** @internal Configured retry count (used by stream reconnects). */
  get _maxRetries(): number {
    return this.#maxRetries;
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
    if (options.maxLifetimeSeconds !== undefined)
      body.max_lifetime_seconds = options.maxLifetimeSeconds;
    if (options.proxy !== undefined) body.proxy = options.proxy;
    if (options.userAgent !== undefined) body.user_agent = options.userAgent;
    if (options.locale !== undefined) body.locale = options.locale;
    if (options.timezone !== undefined) body.timezone = options.timezone;
    if (options.geolocation !== undefined) body.geolocation = options.geolocation;
    if (options.stealth !== undefined) body.stealth = options.stealth;
    if (options.downloads !== undefined) body.downloads = options.downloads;
    if (options.contextId !== undefined) body.context_id = options.contextId;
    if (options.solveCaptchas !== undefined) body.solve_captchas = options.solveCaptchas;
    if (options.metadata !== undefined) body.metadata = options.metadata;
    const session = await this.#client._request<Session>("POST", "/sessions", body);
    return this.#withAbsoluteUrls(session);
  }

  /** List all sessions. URL and token fields are omitted; use `get()` for fresh ones. */
  async list(options: ListSessionsOptions = {}): Promise<Session[]> {
    let path = "/sessions";
    if (options.metadata && Object.keys(options.metadata).length > 0) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(options.metadata)) {
        params.set(`metadata.${key}`, value);
      }
      path += `?${params}`;
    }
    const sessions = await this.#client._request<Session[]>("GET", path);
    return sessions.map((session) => this.#withAbsoluteUrls(session));
  }

  /**
   * Capture a current-viewport image of a live session. Returns the raw
   * image bytes.
   */
  async screenshot(id: string, options: ScreenshotOptions = {}): Promise<Uint8Array> {
    const params = new URLSearchParams();
    if (options.format !== undefined) params.set("format", options.format);
    if (options.quality !== undefined) params.set("quality", String(options.quality));
    const query = params.size > 0 ? `?${params}` : "";
    return this.#client._requestBytes(
      `/sessions/${encodeURIComponent(id)}/screenshot${query}`,
    );
  }

  /**
   * List a downloads-enabled session's files (works during and after the
   * session).
   */
  async listDownloads(id: string): Promise<DownloadFileInfo[]> {
    const data = await this.#client._request<{ files?: DownloadFileInfo[] }>(
      "GET",
      `/sessions/${encodeURIComponent(id)}/downloads`,
    );
    return data.files ?? [];
  }

  /**
   * Fetch one downloaded file's contents (follows the presigned-S3 redirect
   * the server issues after the session ends).
   */
  async downloadFile(id: string, name: string): Promise<Uint8Array> {
    return this.#client._requestBytes(
      `/sessions/${encodeURIComponent(id)}/downloads/${encodeURIComponent(name)}`,
    );
  }

  /**
   * Place a file into a live session's `/downloads` mount (for
   * `input[type=file]` flows — attach it via CDP `DOM.setFileInputFiles`
   * with the returned container `path`).
   *
   * The session must have been created with `downloads: true`.
   */
  async uploadFile(
    id: string,
    content: Uint8Array | ArrayBuffer | Blob,
    filename: string,
  ): Promise<UploadResult> {
    const blob = content instanceof Blob ? content : new Blob([content as BlobPart]);
    const form = new FormData();
    form.set("file", blob, filename);
    return this.#client._request<UploadResult>(
      "POST",
      `/sessions/${encodeURIComponent(id)}/files`,
      form,
    );
  }

  /**
   * Relay a captcha challenge to the server-configured solver and return the
   * solution token for your agent to inject.
   *
   * Throws a 501 `BrowserViewError` when solving is not enabled on the host.
   */
  async solveCaptcha(id: string, options: SolveCaptchaOptions): Promise<string> {
    const body: Record<string, unknown> = {
      type: options.type,
      sitekey: options.sitekey,
      url: options.url,
    };
    if (options.action !== undefined) body.action = options.action;
    const data = await this.#client._request<{ token?: string }>(
      "POST",
      `/sessions/${encodeURIComponent(id)}/captcha/solve`,
      body,
    );
    if (typeof data.token !== "string" || !data.token) {
      throw new BrowserViewError(
        "browserview: unexpected captcha response from the server (missing 'token' field)",
        0,
      );
    }
    return data.token;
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
   * propagates any non-404 API error immediately. A 404 reporting that the
   * live session is not being recorded (one created without `record: true`)
   * fails immediately instead of polling.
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
        if (err.message.includes("not being recorded")) {
          throw new BrowserViewError(
            `browserview: session ${id} was not created with record: true, so it has no replay`,
            err.status,
          );
        }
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
