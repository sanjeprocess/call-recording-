/* global fetch */
// LOCAL TESTING helper: approve devices that are "Awaiting approval".
// Run through approve-device.bat (it makes Node trust the local self-signed certificate).
import console from 'node:console';
import process from 'node:process';
import { createInterface } from 'node:readline';

const BASE = process.env.CALLSYNC_URL ?? 'https://localhost';

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => {
        if (s.startsWith(question)) process.stdout.write(question);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${data?.error?.code ?? ''}`);
  return data;
}

try {
  // Non-interactive use: CALLSYNC_ADMIN_EMAIL / CALLSYNC_ADMIN_PASSWORD / CALLSYNC_APPROVE=all
  const email = process.env.CALLSYNC_ADMIN_EMAIL ?? (await ask('Admin email: '));
  const password =
    process.env.CALLSYNC_ADMIN_PASSWORD ??
    (await ask('Admin password (hidden): ', { hidden: true }));
  const login = await api('/auth/web/login', {
    method: 'POST',
    body: {
      email,
      password,
      deviceId: 'approve-device-script',
      deviceModel: 'approve-device helper',
    },
  });
  const token = login.accessToken;

  const list = await api('/admin/devices?status=PENDING_APPROVAL&pageSize=100', { token });
  if (list.items.length === 0) {
    console.log(
      '\nNo devices are waiting for approval. Sign in on the app first, then run this again.',
    );
    process.exit(0);
  }
  console.log('\nWaiting for approval:');
  list.items.forEach((d, i) => {
    console.log(
      `  ${i + 1}. ${d.agent.displayName} <${d.agent.email}>  -  ${d.model} (${d.kind})  ${d.createdAt}`,
    );
  });
  const pick =
    process.env.CALLSYNC_APPROVE ?? (await ask('\nApprove which? Enter a number, or "all": '));
  const chosen =
    pick.toLowerCase() === 'all' ? list.items : [list.items[Number(pick) - 1]].filter(Boolean);
  if (chosen.length === 0) {
    console.log('Nothing approved.');
    process.exit(1);
  }
  for (const d of chosen) {
    await api(`/admin/devices/${d.id}/approve`, { method: 'POST', token, body: {} });
    console.log(`Approved: ${d.agent.email} - ${d.model}`);
  }
  console.log('\nDone. The app signs in by itself within 30 seconds (or press "Check again").');
} catch (err) {
  console.error(`\nFailed: ${err.message}`);
  console.error('Is the backend running (backend\\dev\\start.bat) and is this an ADMIN account?');
  process.exit(1);
}
