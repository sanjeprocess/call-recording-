// LOCAL SMOKE TESTS ONLY (docker-compose.local.yml). A stand-in for WorkHub24 over HTTPS.
//   POST /oauth/token                -> {access_token, expires_in}
//   POST /api/wf/:workflowId/cards   -> {id}; the body is kept in memory
//   POST /api/cards/:cardId/files    -> 201 (size recorded)
//   GET  /__cards                    -> everything received (for the smoke check)
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import process from 'node:process';

const cards = [];
const files = [];
let seq = 0;

const server = createServer(
  { key: readFileSync('/certs/privkey.pem'), cert: readFileSync('/certs/fullchain.pem') },
  (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const send = (status, json) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      const url = req.url ?? '';
      if (req.method === 'POST' && url === '/oauth/token') {
        return send(200, { access_token: `mock-${Date.now()}`, expires_in: 3600 });
      }
      const card = /^\/api\/wf\/([^/]+)\/cards$/.exec(url);
      if (req.method === 'POST' && card) {
        if (!/^Bearer mock-/.test(req.headers.authorization ?? '')) return send(401, {});
        const id = `mock-card-${++seq}`;
        cards.push({ id, workflowId: card[1], body: JSON.parse(body.toString('utf8')) });
        return send(201, { id });
      }
      const file = /^\/api\/cards\/([^/]+)\/files$/.exec(url);
      if (req.method === 'POST' && file) {
        files.push({ cardId: file[1], bytes: body.length });
        return send(201, { ok: true });
      }
      if (req.method === 'GET' && url === '/__cards') return send(200, { cards, files });
      return send(404, {});
    });
  },
);
server.listen(8443, () => {
  process.stdout.write('wh24-mock listening on 8443\n');
});
