/**
 * Pluggable WorkHub24 authentication (WH24_AUTH_MODE):
 *  - ApiKeyAuth:           a static key sent in a configurable header
 *  - OAuthClientCredentials: client-credentials grant (WorkHub24 /api/auth/token style JSON
 *                          body, or Cognito style form body + Basic auth); the token is
 *                          cached in memory and refreshed 60 s before it expires
 * Credentials and tokens are never logged or put into error messages.
 */
import { Wh24Error, type FetchFn } from './errors.js';

export interface AuthProvider {
  headers(): Promise<Record<string, string>>;
  /** Drop any cached token (after a 401), so the next call fetches a new one. */
  invalidate(): void;
}

export class ApiKeyAuth implements AuthProvider {
  constructor(
    private readonly key: string,
    private readonly header = 'Authorization',
    private readonly prefix = 'Bearer ',
  ) {
    if (!key) throw new Error('WorkHub24 API key is empty');
  }
  headers(): Promise<Record<string, string>> {
    return Promise.resolve({ [this.header]: `${this.prefix}${this.key}` });
  }
  invalidate(): void {
    // static key: nothing cached
  }
}

export interface OAuthOptions {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scope?: string | undefined;
  /** "json": JSON body with client_id/client_secret. "form": form body + HTTP Basic (Cognito). */
  style: 'json' | 'form';
  fetch: FetchFn;
  now?: () => number;
}

const REFRESH_MARGIN_MS = 60_000;
const DEFAULT_EXPIRES_IN_S = 3600;

export class OAuthClientCredentials implements AuthProvider {
  #token: { value: string; expiresAt: number } | null = null;
  #inflight: Promise<string> | null = null;
  readonly #now: () => number;

  constructor(private readonly o: OAuthOptions) {
    if (!o.clientId || !o.clientSecret) throw new Error('WorkHub24 OAuth credentials are empty');
    this.#now = o.now ?? Date.now;
  }

  async headers(): Promise<Record<string, string>> {
    return { Authorization: `Bearer ${await this.#getToken()}` };
  }

  invalidate(): void {
    this.#token = null;
  }

  async #getToken(): Promise<string> {
    if (this.#token && this.#now() < this.#token.expiresAt - REFRESH_MARGIN_MS) {
      return this.#token.value;
    }
    // Single flight: concurrent callers share one token request.
    this.#inflight ??= this.#fetchToken().finally(() => {
      this.#inflight = null;
    });
    return this.#inflight;
  }

  async #fetchToken(): Promise<string> {
    const { o } = this;
    const init: RequestInit =
      o.style === 'json'
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              client_id: o.clientId,
              client_secret: o.clientSecret,
              grant_type: 'client_credentials',
              ...(o.scope ? { scope: o.scope } : {}),
            }),
          }
        : {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
              Authorization: `Basic ${Buffer.from(`${o.clientId}:${o.clientSecret}`).toString('base64')}`,
            },
            body: new URLSearchParams({
              grant_type: 'client_credentials',
              ...(o.scope ? { scope: o.scope } : {}),
            }).toString(),
          };
    let res: Response;
    try {
      res = await o.fetch(o.tokenUrl, { ...init, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new Wh24Error('token request failed (network)', true);
    }
    if (!res.ok) {
      await res.body?.cancel();
      // 5xx / 429 are worth retrying; 4xx means bad credentials or config.
      throw new Wh24Error(
        `token request failed: HTTP ${res.status}`,
        Wh24Error.retryableStatus(res.status),
        res.status,
      );
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new Wh24Error('token response was not JSON', true);
    }
    const b = body as { access_token?: unknown; expires_in?: unknown };
    if (typeof b.access_token !== 'string' || b.access_token.length === 0) {
      throw new Wh24Error('token response had no access_token', false);
    }
    const expiresIn =
      typeof b.expires_in === 'number' && b.expires_in > 0 ? b.expires_in : DEFAULT_EXPIRES_IN_S;
    this.#token = { value: b.access_token, expiresAt: this.#now() + expiresIn * 1000 };
    return b.access_token;
  }
}
