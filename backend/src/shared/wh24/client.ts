/**
 * Minimal WorkHub24 HTTP client. Paths, field keys and bodies come from config
 * (see config.ts / template.ts). Errors are Wh24Error with sanitised messages only.
 */
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type { AuthProvider } from './auth.js';
import type { Wh24FileConfig } from './config.js';
import { Wh24Error, type FetchFn } from './errors.js';
import { getPath, render, type Template, type Vars } from './template.js';

const JSON_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

export interface AttachmentFile {
  filename: string;
  mimeType: string;
  size: number;
  stream: Readable;
}

function fillPath(template: string, values: Record<string, string>): string {
  return template.replace(/\{([A-Za-z]+)\}/g, (_m, k: string) => {
    const v = values[k];
    if (v === undefined) throw new Wh24Error(`path variable ${k} missing`, false);
    return encodeURIComponent(v);
  });
}

function idFrom(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0 && value.length <= 200) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

export class Wh24Client {
  readonly #base: string;

  constructor(
    baseUrl: string,
    private readonly cfg: Wh24FileConfig,
    private readonly auth: AuthProvider,
    private readonly fetchFn: FetchFn = fetch,
  ) {
    this.#base = baseUrl.replace(/\/+$/, '');
  }

  /** JSON request with one transparent re-authentication on 401. */
  async #json(method: string, path: string, body?: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        ...(await this.auth.headers()),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      };
      let res: Response;
      try {
        res = await this.fetchFn(this.#base + path, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: 'error',
          signal: AbortSignal.timeout(JSON_TIMEOUT_MS),
        });
      } catch (err) {
        const timeout = (err as Error).name === 'TimeoutError';
        throw new Wh24Error(timeout ? `${method} timed out` : `${method} failed (network)`, true);
      }
      if (res.status === 401 && attempt === 0) {
        await res.body?.cancel();
        this.auth.invalidate();
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new Wh24Error(
          `${method} failed: HTTP ${res.status}`,
          Wh24Error.retryableStatus(res.status),
          res.status,
        );
      }
      if (res.status === 204) return null;
      try {
        return await res.json();
      } catch {
        throw new Wh24Error(`${method} returned invalid JSON`, true);
      }
    }
  }

  async createCard(workflowId: string, template: Template, vars: Vars): Promise<string> {
    const path = fillPath(this.cfg.cardsPath, { workflowId });
    const res = await this.#json('POST', path, render(template, vars));
    const id = idFrom(getPath(res, this.cfg.cardIdPath));
    if (!id) throw new Wh24Error('card response had no id', false);
    return id;
  }

  /** Optional duplicate check (WH24_DEDUP_LOOKUP): returns an existing card id or null. */
  async findCardByRecordingId(recordingId: string): Promise<string | null> {
    const d = this.cfg.dedupLookup;
    if (!d) return null;
    const res = await this.#json('GET', fillPath(d.pathTemplate, { recordingId }));
    const list = d.resultsPath ? getPath(res, d.resultsPath) : res;
    const first: unknown = Array.isArray(list) ? list[0] : undefined;
    return first === undefined ? null : idFrom(getPath(first, d.idPath));
  }

  /**
   * Streamed multipart/form-data body: text fields, then one file part. The body is
   * generated on the fly from `file.stream` (decrypted segments), so the audio is never
   * buffered whole or written to disk.
   */
  #multipart(fields: Record<string, Template>, fileField: string, file: AttachmentFile) {
    const CRLF = '\r\n';
    const boundary = `----callsync${randomBytes(16).toString('hex')}`;
    let head = '';
    for (const [name, value] of Object.entries(fields)) {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      head += `--${boundary}${CRLF}Content-Disposition: form-data; name="${name}"${CRLF}${CRLF}${text}${CRLF}`;
    }
    const safeName = file.filename.replace(/[^A-Za-z0-9._-]/g, '_');
    head +=
      `--${boundary}${CRLF}` +
      `Content-Disposition: form-data; name="${fileField}"; filename="${safeName}"${CRLF}` +
      `Content-Type: ${file.mimeType}${CRLF}${CRLF}`;
    const pre = Buffer.from(head, 'utf8');
    const post = Buffer.from(`${CRLF}--${boundary}--${CRLF}`, 'utf8');
    async function* parts(): AsyncGenerator<Buffer> {
      yield pre;
      for await (const c of file.stream) yield c as Buffer;
      yield post;
    }
    return {
      body: Readable.toWeb(Readable.from(parts())),
      contentType: `multipart/form-data; boundary=${boundary}`,
      length: pre.length + file.size + post.length,
    };
  }

  /** Send a streamed multipart request. A 401 is not retried in place (the stream can't be replayed). */
  async #sendMultipart(
    method: string,
    path: string,
    what: string,
    m: { body: ReadableStream; contentType: string; length: number },
    file: AttachmentFile,
  ): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchFn(this.#base + path, {
        method,
        headers: {
          Accept: 'application/json',
          ...(await this.auth.headers()),
          'Content-Type': m.contentType,
          'Content-Length': String(m.length),
        },
        body: m.body,
        duplex: 'half',
        redirect: 'error',
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
    } catch (err) {
      file.stream.destroy();
      const timeout = (err as Error).name === 'TimeoutError';
      throw new Wh24Error(timeout ? `${what} timed out` : `${what} failed (network)`, true);
    }
    if (res.status === 401) {
      await res.body?.cancel();
      this.auth.invalidate();
      throw new Wh24Error(`${what} failed: HTTP 401`, true, 401);
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Wh24Error(
        `${what} failed: HTTP ${res.status}`,
        Wh24Error.retryableStatus(res.status),
        res.status,
      );
    }
    return res;
  }

  /**
   * Create the card and attach the recording in ONE multipart request (config cardFileField,
   * e.g. WorkHub24's "callRecordingForMP3" file field). Text fields come from the card template.
   */
  async createCardWithFile(
    workflowId: string,
    template: Template,
    vars: Vars,
    file: AttachmentFile,
  ): Promise<string> {
    const field = this.cfg.cardFileField;
    if (!field) throw new Wh24Error('cardFileField is not configured', false);
    const fields = render(template, vars) as Record<string, Template>;
    const m = this.#multipart(fields, field, file);
    const res = await this.#sendMultipart(
      'POST',
      fillPath(this.cfg.cardsPath, { workflowId }),
      'card upload',
      m,
      file,
    );
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new Wh24Error('card upload returned invalid JSON', true);
    }
    const id = idFrom(getPath(json, this.cfg.cardIdPath));
    if (!id) throw new Wh24Error('card response had no id', false);
    return id;
  }

  /**
   * Stream an attachment to an existing card (config attachment). The body is generated on the
   * fly from `file.stream` (decrypted segments): never buffered whole, never written to disk.
   */
  async uploadAttachment(cardId: string, file: AttachmentFile, vars: Vars): Promise<void> {
    const a = this.cfg.attachment;
    if (!a) throw new Wh24Error('attachment upload is not configured', false);
    const fields = render(a.fields, vars) as Record<string, Template>;
    const m = this.#multipart(fields, a.fieldName, file);
    const res = await this.#sendMultipart(
      a.method,
      fillPath(a.pathTemplate, { cardId }),
      'attachment upload',
      m,
      file,
    );
    await res.body?.cancel();
  }
}
