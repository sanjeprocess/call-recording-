/**
 * A local HTTP stand-in for WorkHub24, so the real fetch-based client is exercised.
 * Routes (all configurable through `override`):
 *   POST /oauth/token                   -> {access_token, expires_in}
 *   POST /api/wf/:workflowId/cards      -> {id: "card-N"}
 *   GET  /api/search/:recordingId       -> {items: [...]} (from `existingCards`)
 *   POST /api/cards/:cardId/files       -> 201
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockRequest {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

export interface MockReply {
  status: number;
  json?: unknown;
  delayMs?: number;
}

export class MockWh24 {
  readonly requests: MockRequest[] = [];
  /** recordingId -> existing card id, for dedup lookups. */
  readonly existingCards = new Map<string, string>();
  /** Return a reply to take over a request, or undefined for the default behaviour. */
  override: ((r: MockRequest) => MockReply | undefined) | null = null;
  tokenExpiresIn = 3600;
  #server: Server | null = null;
  #cardSeq = 0;
  #tokenSeq = 0;
  baseUrl = '';

  async start(): Promise<string> {
    this.#server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const r: MockRequest = {
          method: req.method ?? '',
          path: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks),
        };
        this.requests.push(r);
        const reply = this.override?.(r) ?? this.#default(r);
        setTimeout(() => {
          res.writeHead(reply.status, { 'Content-Type': 'application/json' });
          res.end(reply.json === undefined ? '' : JSON.stringify(reply.json));
        }, reply.delayMs ?? 0);
      });
    });
    await new Promise<void>((resolve) => this.#server!.listen(0, '127.0.0.1', resolve));
    const { port } = this.#server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${port}`;
    return this.baseUrl;
  }

  #default(r: MockRequest): MockReply {
    if (r.method === 'POST' && r.path === '/oauth/token') {
      return {
        status: 200,
        json: { access_token: `tok-${++this.#tokenSeq}`, expires_in: this.tokenExpiresIn },
      };
    }
    if (r.method === 'POST' && /^\/api\/wf\/[^/]+\/cards$/.test(r.path)) {
      return { status: 201, json: { id: `card-${++this.#cardSeq}` } };
    }
    const search = /^\/api\/search\/([^/]+)$/.exec(r.path);
    if (r.method === 'GET' && search?.[1]) {
      const id = this.existingCards.get(decodeURIComponent(search[1]));
      return { status: 200, json: { items: id ? [{ id }] : [] } };
    }
    if (r.method === 'POST' && /^\/api\/cards\/[^/]+\/files$/.test(r.path)) {
      return { status: 201, json: { ok: true } };
    }
    return { status: 404, json: { error: 'not found' } };
  }

  /** Card-creation requests to a workflow (parsed JSON bodies). */
  cardsFor(workflowId: string): Record<string, unknown>[] {
    return this.requests
      .filter((r) => r.method === 'POST' && r.path === `/api/wf/${workflowId}/cards`)
      .map((r) => JSON.parse(r.body.toString('utf8')) as Record<string, unknown>);
  }

  reset(): void {
    this.requests.length = 0;
    this.existingCards.clear();
    this.override = null;
    this.tokenExpiresIn = 3600;
    this.#cardSeq = 0;
    this.#tokenSeq = 0;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      if (this.#server)
        this.#server.close(() => {
          resolve();
        });
      else resolve();
    });
  }
}

/** A complete, valid config file for tests (paths match MockWh24). */
export function testWh24File(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    cardsPath: '/api/wf/{workflowId}/cards',
    cardIdPath: 'id',
    card: {
      title: 'Call {{direction}} {{phoneMasked}} - {{agentName}}',
      link: '{{viewerUrl}}',
      rid: '{{recordingId}}',
      phone: '{{phoneNumber}}',
      seconds: '{{durationSec}}',
    },
    alertCard: { title: '[call-sync] {{alertKind}}', message: '{{alertMessage}}' },
    oauth: { tokenUrl: 'http://127.0.0.1:1/oauth/token', style: 'json' },
    dedupLookup: { pathTemplate: '/api/search/{recordingId}', resultsPath: 'items', idPath: 'id' },
    attachment: {
      pathTemplate: '/api/cards/{cardId}/files',
      method: 'POST',
      fieldName: 'file',
      fields: { recording: '{{recordingId}}' },
    },
    ...overrides,
  };
}
