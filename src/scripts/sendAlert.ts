/**
 * Send an operational alert card from the host (e.g. the certbot renewal wrapper):
 *
 *   docker compose exec -T worker node dist/scripts/sendAlert.js \
 *     --kind CERT_RENEW_FAILED --message "certbot renew exited with 1"
 *
 * Exit code 0 when the card was created, 1 when it fell back to the error log.
 * Messages must not contain PII.
 */
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createLogger } from '../shared/logger.js';
import { ALERT_KINDS, Alerter } from '../shared/wh24/alerts.js';
import { Wh24Client } from '../shared/wh24/client.js';
import { createAuthProvider, loadWh24Settings } from '../shared/wh24/config.js';

const Args = z.object({
  kind: z.enum(ALERT_KINDS),
  message: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[^\p{Cc}]+$/u),
});

const { values } = parseArgs({
  options: { kind: { type: 'string' }, message: { type: 'string' } },
  strict: true,
});
const args = Args.safeParse(values);
if (!args.success) {
  process.stderr.write(`usage: sendAlert --kind <${ALERT_KINDS.join('|')}> --message <text>\n`);
  process.exit(2);
}

const logger = createLogger({ level: process.env.LOG_LEVEL ?? 'info', name: 'send-alert' });
const s = loadWh24Settings();
const client = new Wh24Client(s.env.WORKHUB24_API_BASE_URL, s.file, createAuthProvider(s, fetch));
const ok = await new Alerter(client, s.env.WH24_ALERT_WORKFLOW_ID, s.file.alertCard, logger).send(
  args.data.kind,
  args.data.message,
);
process.exit(ok ? 0 : 1);
