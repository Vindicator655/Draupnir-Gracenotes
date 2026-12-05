// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { Extracted, parseFormatted } from "./extract";
import { findHandles } from "./handles";
import { kit as builtInKit } from "./kit";
import { findLinksInText, judgeUrl, JudgeContext, Verdict } from "./links";
import { normalise } from "./normalise";
import { findPhones } from "./phones";
import {
  DetectSettings,
  FeedLookup,
  Field,
  FIELDS,
  Finding,
  FindingKind,
  Kit,
  Span,
} from "./types";
import { MAX_FIELD_LENGTH } from "./extract";

export * from "./types";
export { kit } from "./kit";

export type DetectResult = {
  findings: Finding[];
  /** Every field that was given, masked where it had findings. */
  masked: Partial<Record<Field, string>>;
  kinds: FindingKind[];
  truncated: boolean;
  /** A formatted body had too many tags or could not be parsed (counted, never thrown). */
  parseFailed: boolean;
  failed: boolean;
};

/** Test hook: called once per scanned field, so a test can inject a throwing rule. */
export type DetectHooks = { beforeRules?: (field: Field) => void };

const VERDICT_KIND: Record<Exclude<Verdict, "allow">, FindingKind> = {
  block_social: "social_link",
  block_shortener: "shortener",
  block_feed: "feed",
  block_unknown: "unknown_link",
  block_mismatch: "mismatch",
  block_scheme: "scheme",
  block_host_form: "host_form",
};

const CONTACT_KINDS: FindingKind[] = ["phone", "handle", "social_link"];

/**
 * Runs the whole kit over the extracted texts. Never throws: any internal error
 * returns no findings and `failed: true` (fail open, the message is let through).
 */
export function detect(
  texts: Extracted,
  settings: DetectSettings,
  feeds: FeedLookup | null = null,
  hooks?: DetectHooks
): DetectResult {
  const masked: Partial<Record<Field, string>> = { ...texts.fields };
  const kit = settings.kit ?? builtInKit;
  try {
    const ctx: JudgeContext = {
      allowHosts: settings.allowHosts,
      blockHosts: settings.blockHosts,
      policy: settings.policy,
      blockShorteners: settings.blockShorteners,
      feeds,
    };
    const findings: Finding[] = [];
    let truncated = texts.truncated;
    let parseFailed = false;
    for (const field of FIELDS) {
      const raw = texts.fields[field];
      if (raw === undefined || texts.skip.includes(field)) {
        continue;
      }
      const text =
        raw.length > MAX_FIELD_LENGTH ? raw.slice(0, MAX_FIELD_LENGTH) : raw;
      truncated = truncated || text.length < raw.length;
      hooks?.beforeRules?.(field);
      let every: Finding[];
      if (field.endsWith("formatted_body")) {
        const scanned = scanFormatted(text, field, settings, ctx, kit);
        parseFailed = parseFailed || scanned.parseFailed;
        every = scanned.findings;
      } else {
        every = scanText(text, field, settings, ctx, kit);
      }
      // Reported findings keep the one-per-range rule; masking uses all of them.
      const found = resolve(every);
      if (texts.overCap?.includes(field) === true) {
        // Only the first part was judged. Treat the whole field as a finding
        // (a link-kind one, the placeholder replaces all of it) rather than
        // let unjudged text through.
        const whole: Finding = {
          kind: "unknown_link",
          start: 0,
          end: Array.from(raw).length,
          field,
        };
        found.length = 0;
        found.push(whole);
        every.push(whole);
      }
      masked[field] = safeMask(raw, every, field, settings, ctx, kit);
      findings.push(...found);
    }
    // new_body equal to new_filename is scanned once, as the filename; the body
    // never carries the raw text. (body equal to filename is pinned raw by the
    // shared vector t-caption-filename: held as NEEDS_DECISION.)
    if (texts.skip.includes("new_body") && masked.new_filename !== undefined) {
      masked.new_body = masked.new_filename;
    }
    return {
      findings,
      masked,
      kinds: findings.map((f) => f.kind),
      truncated,
      parseFailed,
      failed: false,
    };
  } catch {
    return {
      findings: [],
      masked: { ...texts.fields },
      kinds: [],
      truncated: false,
      parseFailed: false,
      failed: true,
    };
  }
}

function enabled(kind: FindingKind, settings: DetectSettings): boolean {
  switch (kind) {
    case "phone":
    case "phone_suspect":
      return settings.detectPhones;
    case "handle":
    case "handle_suspect":
      return settings.detectHandles;
    case "social_link":
      return settings.detectSocialLinks;
    default:
      return true;
  }
}

function scanText(
  text: string,
  field: Field,
  settings: DetectSettings,
  ctx: JudgeContext,
  kit: Kit
): Finding[] {
  const { shadow, map } = normalise(text, kit);
  const chars = Array.from(shadow);
  const shadowFindings: Finding[] = [];
  const allowed: Span[] = [];
  const urls: Span[] = [];
  for (const span of findLinksInText(shadow, kit)) {
    urls.push(span);
    const verdict = judgeUrl(
      chars.slice(span.start, span.end).join(""),
      undefined,
      kit,
      ctx
    );
    if (verdict === "allow") {
      allowed.push(span);
    } else {
      shadowFindings.push({ kind: VERDICT_KIND[verdict], ...span, field });
    }
  }
  shadowFindings.push(
    ...findPhones(shadow, kit, settings, allowed),
    ...findHandles(shadow, kit, settings, urls)
  );
  return shadowFindings
    .filter((f) => enabled(f.kind, settings))
    .map((f) => ({
      kind: f.kind,
      start: map[f.start] ?? 0,
      end: (map[f.end - 1] ?? 0) + 1,
      field,
    }));
}

function scanFormatted(
  html: string,
  field: Field,
  settings: DetectSettings,
  ctx: JudgeContext,
  kit: Kit
): { findings: Finding[]; parseFailed: boolean } {
  const { anchors, images, parseFailed } = parseFormatted(html);
  const targets = [
    ...anchors.map((a) => ({
      url: a.href,
      text: a.text as string | undefined,
      start: a.start,
      end: a.end,
      ambiguous: a.ambiguous,
    })),
    ...images.map((i) => ({
      url: i.src,
      text: undefined,
      start: i.start,
      end: i.end,
      ambiguous: i.ambiguous,
    })),
  ];
  const out: Finding[] = [];
  for (const t of targets) {
    if (t.ambiguous) {
      out.push({ kind: "host_form", start: t.start, end: t.end, field });
      continue;
    }
    if (/^\s*(?:mailto|tel):/i.test(t.url)) {
      continue; // ponytail: contact hrefs are not judged here; the visible text is in body
    }
    const verdict = judgeUrl(t.url, t.text, kit, ctx);
    if (verdict !== "allow") {
      out.push({
        kind: VERDICT_KIND[verdict],
        start: t.start,
        end: t.end,
        field,
      });
    }
  }
  return {
    findings: out.filter((f) => enabled(f.kind, settings)),
    parseFailed,
  };
}

/** Sorted by start, the longer wins; a finding overlapping a kept one is dropped. */
function resolve(findings: Finding[]): Finding[] {
  const sorted = [...findings].sort(
    (a, b) => a.start - b.start || b.end - a.end
  );
  const out: Finding[] = [];
  for (const f of sorted) {
    const last = out[out.length - 1];
    if (last === undefined || f.start >= last.end) {
      out.push(f);
    }
  }
  return out;
}

const isMasked = (f: Finding, settings: DetectSettings): boolean =>
  !(
    f.kind === "handle_suspect" ||
    (f.kind === "phone_suspect" && !settings.strictNumbers)
  );

const placeholderFor = (
  kind: FindingKind,
  settings: DetectSettings,
  kit: Kit
): string =>
  CONTACT_KINDS.includes(kind) || kind === "phone_suspect"
    ? (settings.contactPlaceholder ?? kit.contact_placeholder)
    : (settings.linkPlaceholder ?? kit.link_placeholder);

/**
 * Masks the findings. Findings that overlap, even partly, are one range, so no
 * tail of a number is left behind. The result is judged again; if anything that
 * would be masked is still found, the whole field is replaced by a placeholder.
 */
function safeMask(
  text: string,
  findings: Finding[],
  field: Field,
  settings: DetectSettings,
  ctx: JudgeContext,
  kit: Kit
): string {
  const masked = mask(text, findings, settings, kit);
  if (field.endsWith("formatted_body") || masked === text) {
    return masked;
  }
  const again = scanText(masked, field, settings, ctx, kit).filter((f) =>
    isMasked(f, settings)
  );
  if (again.length === 0) {
    return masked;
  }
  return settings.contactPlaceholder ?? kit.contact_placeholder;
}

function mask(
  text: string,
  findings: Finding[],
  settings: DetectSettings,
  kit: Kit
): string {
  const chars = Array.from(text);
  const ranges: { start: number; end: number; kind: FindingKind }[] = [];
  for (const f of [...findings]
    .filter((x) => isMasked(x, settings))
    .sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = ranges[ranges.length - 1];
    if (last !== undefined && f.start < last.end) {
      last.end = Math.max(last.end, f.end);
      if (CONTACT_KINDS.includes(f.kind)) {
        last.kind = f.kind; // a contact detail anywhere in the range wins
      }
    } else {
      ranges.push({ start: f.start, end: f.end, kind: f.kind });
    }
  }
  for (const r of ranges.reverse()) {
    chars.splice(
      r.start,
      r.end - r.start,
      placeholderFor(r.kind, settings, kit)
    );
  }
  return chars.join("");
}
