/**
 * Server-rendered viewer pages. Every dynamic value goes through `esc` (or `attr`), and
 * pages run under a strict per-response CSP with a nonce for the one inline <style>.
 * No JavaScript is used at all (the SameSite bounce is a meta refresh).
 */
import { randomBytes } from 'node:crypto';
import type { Response } from 'express';

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

export function esc(value: string | number | null | undefined): string {
  return String(value ?? '').replace(/[&<>"'`]/g, (c) => ESC[c] ?? c);
}

const STYLE = `
:root{--bg:#f5f7fb;--card:#fff;--text:#14213d;--muted:#5b6475;--brand:#1f5fbf;--danger:#b42318;--border:#dde3ee}
@media (prefers-color-scheme:dark){:root{--bg:#0f1420;--card:#171e2e;--text:#e8ecf4;--muted:#9aa4b8;--brand:#6ea2ff;--danger:#ff8a80;--border:#2a3448}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:560px;margin:0 auto;padding:32px 16px}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:24px}
h1{font-size:1.35rem;margin:0 0 16px}p{margin:0 0 12px}.muted{color:var(--muted)}
label{display:block;font-weight:600;margin:12px 0 4px}
input{width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);font-size:1rem}
button,.btn{display:inline-block;margin-top:16px;padding:10px 18px;border:0;border-radius:8px;background:var(--brand);color:#fff;font-size:1rem;font-weight:600;cursor:pointer;text-decoration:none}
button.link{background:none;color:var(--brand);padding:0;margin:0;font-weight:500}
.error{color:var(--danger);font-weight:600}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0 0 16px}dt{color:var(--muted)}dd{margin:0}
audio{width:100%;margin-top:8px}header{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px}
`;

export interface Page {
  status: number;
  title: string;
  body: string;
  /** Extra <head> markup (already escaped). */
  head?: string;
}

/** Send a page with its own CSP (overrides the API's default-src 'none' policy). */
export function sendPage(res: Response, page: Page): void {
  const nonce = randomBytes(16).toString('base64');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'none'",
      `style-src 'nonce-${nonce}'`,
      "media-src 'self'",
      "img-src 'self' data:",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join('; '),
  );
  res.setHeader('Cache-Control', 'no-store');
  res
    .status(page.status)
    .type('html')
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<meta name="referrer" content="no-referrer">` +
        `<title>${esc(page.title)}</title>${page.head ?? ''}` +
        `<style nonce="${nonce}">${STYLE}</style></head>` +
        `<body><main>${page.body}</main></body></html>`,
    );
}

export function loginPage(o: { csrf: string; next: string; error?: string }): Page {
  return {
    status: o.error ? 401 : 200,
    title: 'Sign in · Call recordings',
    body: `<div class="card"><h1>Sign in</h1>
<p class="muted">Sign in to listen to call recordings.</p>
${o.error ? `<p class="error" role="alert">${esc(o.error)}</p>` : ''}
<form method="post" action="/viewer/login" autocomplete="on">
<input type="hidden" name="csrf" value="${esc(o.csrf)}">
<input type="hidden" name="next" value="${esc(o.next)}">
<label for="email">Email</label><input id="email" name="email" type="email" required maxlength="254" autocomplete="username">
<label for="password">Password</label><input id="password" name="password" type="password" required maxlength="256" autocomplete="current-password">
<button type="submit">Sign in</button></form></div>`,
  };
}

export function bouncePage(target: string): Page {
  // Re-request the same URL from this origin, so SameSite=Strict cookies are sent.
  return {
    status: 200,
    title: 'Opening recording…',
    head: `<meta http-equiv="refresh" content="0;url=${esc(target)}">`,
    body: `<div class="card"><p>Opening recording…</p><p><a class="btn" href="${esc(target)}">Continue</a></p></div>`,
  };
}

export function messagePage(status: 404 | 410, signedIn: boolean, csrf?: string): Page {
  const text =
    status === 410
      ? {
          title: 'Recording expired',
          msg: 'This recording has passed its retention period and was deleted.',
        }
      : {
          title: 'Not found',
          msg: 'This recording does not exist, or you do not have access to it.',
        };
  return {
    status,
    title: text.title,
    body: `<div class="card"><h1>${esc(text.title)}</h1><p class="muted">${esc(text.msg)}</p>${
      signedIn && csrf ? logoutForm(csrf) : ''
    }</div>`,
  };
}

export function logoutForm(csrf: string): string {
  return `<form method="post" action="/viewer/logout"><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="link" type="submit">Sign out</button></form>`;
}

export interface PlayerInfo {
  id: string;
  agentName: string;
  direction: string | null;
  phoneMasked: string | null;
  contactName: string | null;
  startTime: string | null;
  durationSec: number | null;
}

function fmtDuration(sec: number | null): string {
  if (sec === null) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function playerPage(p: PlayerInfo, csrf: string, viewer: string): Page {
  return {
    status: 200,
    title: 'Call recording',
    body: `<header><span class="muted">Signed in as ${esc(viewer)}</span>${logoutForm(csrf)}</header>
<div class="card"><h1>Call recording</h1>
<dl>
<dt>Agent</dt><dd>${esc(p.agentName)}</dd>
<dt>Direction</dt><dd>${esc(p.direction ?? '—')}</dd>
<dt>Number</dt><dd>${esc(p.phoneMasked ?? '—')}</dd>
<dt>Contact</dt><dd>${esc(p.contactName ?? '—')}</dd>
<dt>Started</dt><dd>${esc(p.startTime ?? '—')}</dd>
<dt>Duration</dt><dd>${esc(fmtDuration(p.durationSec))}</dd>
</dl>
<audio controls preload="metadata" src="/r/${esc(p.id)}/audio">Your browser cannot play this recording.</audio>
</div>`,
  };
}

export function homePage(csrf: string, viewer: string): Page {
  return {
    status: 200,
    title: 'Call recordings',
    body: `<header><span class="muted">Signed in as ${esc(viewer)}</span>${logoutForm(csrf)}</header>
<div class="card"><h1>Call recordings</h1><p class="muted">Open a recording from its WorkHub24 card.</p></div>`,
  };
}
