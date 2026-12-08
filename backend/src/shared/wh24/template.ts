/**
 * WorkHub24 request bodies are built from JSON templates in config/workhub24.json, so
 * field keys and card layout are configuration, never code.
 *
 *   "Call {{direction}} {{phoneMasked}}"  -> string interpolation
 *   "{{durationSec}}"                     -> the raw value (number, null, ...) when a
 *                                            string is exactly one placeholder
 *
 * Values are inserted into the parsed JSON structure (never into JSON text), so they
 * cannot change the structure of the request.
 */

export const CARD_VARS = [
  'recordingId',
  'viewerUrl',
  'agentName',
  'agentEmail',
  'phoneNumber',
  'phoneMasked',
  'direction',
  'callType',
  'startTime',
  'durationSec',
  'contactName',
  'uploadedAt',
  'fileSize',
  'mimeType',
] as const;
export const ALERT_VARS = ['alertKind', 'alertMessage', 'occurredAt'] as const;

export type TemplateValue = string | number | boolean | null;
export type Vars = Record<string, TemplateValue>;
export type Template = string | number | boolean | null | Template[] | { [k: string]: Template };

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;
const WHOLE = /^\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}$/;

/** Every placeholder used anywhere in a template. */
export function placeholders(t: Template): Set<string> {
  const out = new Set<string>();
  const walk = (v: Template): void => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(PLACEHOLDER)) if (m[1]) out.add(m[1]);
    } else if (Array.isArray(v)) {
      v.forEach(walk);
    } else if (v && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) {
        if (PLACEHOLDER.test(k)) throw new Error('placeholders are not allowed in object keys');
        PLACEHOLDER.lastIndex = 0;
        walk(child);
      }
    }
  };
  walk(t);
  return out;
}

/** Throws if a template uses a variable outside `allowed` (checked at startup). */
export function assertTemplateVars(t: Template, allowed: readonly string[], what: string): void {
  const unknown = [...placeholders(t)].filter((p) => !allowed.includes(p));
  if (unknown.length) throw new Error(`${what}: unknown template variables: ${unknown.join(', ')}`);
}

export function render(t: Template, vars: Vars): Template {
  if (typeof t === 'string') {
    const whole = WHOLE.exec(t);
    if (whole?.[1]) return vars[whole[1]] ?? null;
    return t.replace(PLACEHOLDER, (_m, name: string) => {
      const v = vars[name];
      return v === null || v === undefined ? '' : String(v);
    });
  }
  if (Array.isArray(t)) return t.map((x) => render(x, vars));
  if (t && typeof t === 'object') {
    const out: Record<string, Template> = {};
    for (const [k, v] of Object.entries(t)) out[k] = render(v, vars);
    return out;
  }
  return t;
}

/** Read a value at a dotted path ("data.id", "items.0.id") from a JSON response. */
export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}
