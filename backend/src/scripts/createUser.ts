/**
 * Create an agent / supervisor / admin.
 *
 *   docker compose run --rm -it api node dist/scripts/createUser.js \
 *     --email admin@example.com --name "Admin" --role ADMIN [--supervisor-email s@example.com] \
 *     [--approve-device-id <androidId> --device-model "Pixel 9"]
 *
 * The password is read from stdin (hidden prompt on a TTY, or piped), never from argv,
 * so it does not appear in shell history or the process list.
 */
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { hashPassword } from '../shared/auth/passwords.js';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../shared/constants.js';
import { createDb } from '../shared/db.js';
import { DeviceIdSchema } from '../api/routes/auth.js';

const Args = z.object({
  email: z
    .email()
    .max(254)
    .transform((e) => e.toLowerCase()),
  name: z.string().min(1).max(100),
  role: z.enum(['AGENT', 'SUPERVISOR', 'ADMIN']),
  'supervisor-email': z.email().optional(),
  'approve-device-id': DeviceIdSchema.optional(),
  'device-model': z.string().min(1).max(100).optional(),
});

async function readPassword(): Promise<string> {
  // Undefined (falsy) when stdin is a pipe, despite the boolean type.
  const tty = process.stdin.isTTY;
  // Piped input (scripts): no terminal mode and no output stream, so readline can never
  // echo the password into a console or a CI log.
  const rl = tty
    ? createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    : createInterface({ input: process.stdin, terminal: false });
  if (tty) {
    const write = rl as unknown as { _writeToOutput: (s: string) => void };
    process.stdout.write('Password: ');
    write._writeToOutput = () => undefined; // hide typed characters
  }
  const line = await new Promise<string>((resolve) => rl.once('line', resolve));
  rl.close();
  if (tty) process.stdout.write('\n');
  return line;
}

function fail(msg: string): never {
  process.stderr.write(`${msg}\n`);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string' },
    'supervisor-email': { type: 'string' },
    'approve-device-id': { type: 'string' },
    'device-model': { type: 'string' },
  },
  strict: true,
});
const parsed = Args.safeParse(values);
if (!parsed.success)
  fail(`Invalid arguments: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
const args = parsed.data;

const password = await readPassword();
if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
  fail(`Password must be ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} characters`);
}

const url = process.env.DATABASE_URL;
if (!url) fail('DATABASE_URL is not set');
const db = createDb(url);

try {
  let supervisorId: string | null = null;
  if (args['supervisor-email']) {
    const sup = await db.agent.findUnique({
      where: { email: args['supervisor-email'].toLowerCase() },
    });
    if (sup?.role !== 'SUPERVISOR') fail('Supervisor not found or not a SUPERVISOR');
    supervisorId = sup.id;
  }
  const agent = await db.agent.create({
    data: {
      email: args.email,
      displayName: args.name,
      role: args.role,
      passwordHash: await hashPassword(password),
      supervisorId,
    },
  });
  if (args['approve-device-id']) {
    await db.device.create({
      data: {
        agentId: agent.id,
        deviceId: args['approve-device-id'],
        model: args['device-model'] ?? 'bootstrap',
        status: 'ACTIVE',
        approvedAt: new Date(),
      },
    });
  }
  process.stdout.write(`Created ${agent.role} ${agent.email} (${agent.id})\n`);
} finally {
  await db.$disconnect();
}
