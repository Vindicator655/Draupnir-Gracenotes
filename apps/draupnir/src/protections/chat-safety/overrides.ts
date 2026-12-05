// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

/**
 * A published ruleset (GET /internal/chat-safety/ruleset, plan 261205-AP-CT00)
 * applied on top of the fixed kit, with the same meaning as the Synapse module's
 * ruleset.py. Pure: no I/O, never throws. buildLive returns a Live or null, and
 * null always means "keep what you have", never "no rules".
 *
 * Applied entry kinds: blocked_host, allowed_host, extra_social_host,
 * shortener_host, blocked_handle_trigger, contact_placeholder, link_placeholder.
 * NOT applied: phone_prefix_flag and phone_prefix_ignore (whether the "+"
 * matters and the order of ignore against flag are unanswered). An unknown kind
 * is ignored; an unknown mode is not applied. popup_wording and the wording map
 * are for the sender card, which the bot does not show.
 */
import { compiledFor } from "../moderation-kit/compiled";
import { detect } from "../moderation-kit";
import { buildExtracted } from "../moderation-kit/extract";
import { DEFAULT_DETECT_SETTINGS, Kit } from "../moderation-kit/types";
import { isStoplisted } from "./trigger-stoplist";
import { checkKit, VectorFile } from "./vectorCheck";

export const DRAUPNIR_MODES = ["off", "report", "redact"] as const;
export type DraupnirMode = (typeof DRAUPNIR_MODES)[number];

export const MAX_ENTRIES = 500;
export const MAX_PER_KIND = 100;
export const MAX_TRIGGERS = 200;
/** One hostile body must not be able to pin the version above every later publish. */
export const MAX_VERSION = 2 ** 31 - 1;

const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TRIGGER = /^[a-z0-9 .]{2,30}$/;
const CONTROL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
// A short list of public suffixes and shared-hosting parents: allowing one would allow every site under it.
const PUBLIC_SUFFIXES = new Set(
  `co.uk org.uk ac.uk gov.uk me.uk ltd.uk com.au net.au org.au co.in net.in org.in ac.in gov.in edu.in
co.nz com.br co.za co.jp github.io gitlab.io herokuapp.com vercel.app netlify.app pages.dev workers.dev blogspot.com
wordpress.com appspot.com firebaseapp.com web.app onrender.com azurewebsites.net cloudfront.net amazonaws.com ngrok.io
ngrok-free.app repl.co glitch.me weebly.com wixsite.com square.site notion.site`.split(
    /\s+/
  )
);

export type Live = {
  kit: Kit;
  /** The draupnir mode the owner published; null while running the built-in kit. */
  publishedMode: DraupnirMode | null;
  /** The published version applied; null while running the built-in kit. */
  version: number | null;
};

/** CT00, safer wins: the less strict of the deploy mode and the published one. */
export function effectiveMode(
  deploy: DraupnirMode,
  published: DraupnirMode | null
): DraupnirMode {
  if (published === null) {
    return deploy;
  }
  return DRAUPNIR_MODES.indexOf(published) < DRAUPNIR_MODES.indexOf(deploy)
    ? published
    : deploy;
}

export const builtInLive = (kit: Kit): Live => ({
  kit,
  publishedMode: null,
  version: null,
});

type Entry = { kind?: unknown; value?: unknown };
type Parsed = { version: number; mode: DraupnirMode; entries: Entry[] };

function parse(body: unknown): Parsed | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const b = body as Record<string, unknown>;
  const v = b["version"];
  if (
    typeof v !== "number" ||
    !Number.isInteger(v) ||
    v < 1 ||
    v > MAX_VERSION
  ) {
    return null;
  }
  const modes = b["modes"];
  const mode =
    typeof modes === "object" && modes !== null
      ? (modes as Record<string, unknown>)["draupnir"]
      : undefined;
  if (!(DRAUPNIR_MODES as readonly unknown[]).includes(mode)) {
    return null; // an unknown mode is not applied
  }
  const entries = b["entries"];
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) {
    return null;
  }
  const wording = b["wording"] ?? {};
  if (typeof wording !== "object" || Array.isArray(wording)) {
    return null;
  }
  const count = new Map<unknown, number>();
  for (const e of entries as unknown[]) {
    const k =
      typeof e === "object" && e !== null && !Array.isArray(e)
        ? (e as Entry).kind
        : undefined;
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  for (const [k, n] of count) {
    if (n > (k === "blocked_handle_trigger" ? MAX_TRIGGERS : MAX_PER_KIND)) {
      return null; // over any cap the whole ruleset is rejected, never trimmed
    }
  }
  for (const e of entries as unknown[]) {
    const t =
      typeof e === "object" && e !== null && !Array.isArray(e)
        ? (e as Entry)
        : null;
    if (
      t?.kind === "blocked_handle_trigger" &&
      typeof t.value === "string" &&
      isStoplisted(t.value)
    ) {
      return null; // a common word as a trigger would redact ordinary chat: the whole ruleset is rejected
    }
  }
  return {
    version: v,
    mode: mode as DraupnirMode,
    entries: entries as Entry[],
  };
}

function host(v: unknown): string | null {
  if (typeof v !== "string") {
    return null;
  }
  const h = v.trim().toLowerCase();
  const labels = h.split(".");
  return h.length <= 253 &&
    labels.length >= 2 &&
    labels.every((x) => HOST.test(x))
    ? h
    : null;
}

function text(v: string, cap: number): string | null {
  return v.length <= cap && !CONTROL.test(v) && !/[<>@]/.test(v) ? v : null;
}

/** A new Kit: the base rules plus the entries. The base is never edited. */
function merge(base: Kit, entries: Entry[]): Kit {
  const r = structuredClone(base);
  const blocked: string[] = [];
  const lists = {
    allowed_host: r.allow_hosts,
    extra_social_host: r.social_hosts,
    shortener_host: r.shortener_hosts,
  } as Record<string, string[]>;
  for (const e of entries) {
    if (typeof e !== "object" || Array.isArray(e)) {
      continue;
    }
    const { kind, value } = e;
    if (
      kind === "blocked_host" ||
      kind === "allowed_host" ||
      kind === "extra_social_host" ||
      kind === "shortener_host"
    ) {
      const h = host(value);
      if (h === null || (kind === "allowed_host" && PUBLIC_SUFFIXES.has(h))) {
        continue;
      }
      (kind === "blocked_host" ? blocked : (lists[kind] as string[])).push(h);
    } else if (kind === "blocked_handle_trigger") {
      const t = typeof value === "string" ? value.trim().toLowerCase() : "";
      if (TRIGGER.test(t) && /[a-z0-9]/.test(t)) {
        r.triggers.push(t); // handles.ts matches triggers as whole words, case-folded
      }
    } else if (kind === "contact_placeholder" || kind === "link_placeholder") {
      const t = typeof value === "string" ? text(value.trim(), 60) : null;
      if (t !== null && t !== "") {
        r[kind] = t;
      }
    }
  }
  r.blocked_hosts = blocked;
  return r;
}

/**
 * The Live to swap in, or null (keep the old one). Runs the shared vectors on the
 * merged ruleset (CT08) and compiles every pattern here, off the message path.
 */
export function buildLive(
  base: Kit,
  vectors: VectorFile,
  body: unknown
): Live | null {
  try {
    const p = parse(body);
    if (p === null) {
      return null;
    }
    const merged = merge(base, p.entries);
    // A placeholder must itself detect clean, or the masker would replace the
    // whole field with a dirty string; a dirty one is dropped.
    for (const k of ["contact_placeholder", "link_placeholder"] as const) {
      if (
        merged[k] !== base[k] &&
        detect(buildExtracted({ body: merged[k] }), {
          ...DEFAULT_DETECT_SETTINGS,
          kit: merged,
        }).findings.length > 0
      ) {
        merged[k] = base[k];
      }
    }
    // The vectors pin the wording of the two placeholders, so they run with the
    // kit's own; that the published ones are clean was checked just above.
    const { contact_placeholder: cp, link_placeholder: lp } = merged;
    merged.contact_placeholder = base.contact_placeholder;
    merged.link_placeholder = base.link_placeholder;
    const failed = checkKit(merged, vectors);
    merged.contact_placeholder = cp;
    merged.link_placeholder = lp;
    if (failed !== null) {
      return null;
    }
    compiledFor(merged);
    return {
      kit: Object.freeze(merged),
      publishedMode: p.mode,
      version: p.version,
    };
  } catch {
    return null;
  }
}
