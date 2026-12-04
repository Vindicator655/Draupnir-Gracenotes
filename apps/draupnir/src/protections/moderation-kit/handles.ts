// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { Finding, FindingKind, Kit, Span } from "./types";

const ALNUM = /[\p{L}\p{N}]/u;
const EMAIL_LOCAL = /[a-z0-9._%+-]/;

const isAlnum = (ch: string | undefined): boolean =>
  ch !== undefined && ALNUM.test(ch);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Handle rules H2 to H4 (spec 261204-AS-CT01) over the lowercased shadow text,
 * offsets in shadow code points. Social-host links belong to links.ts.
 * `skipSpans` are URL spans: a handle shape inside one is left to the link rules.
 */
export function findHandles(
  shadow: string,
  kit: Kit,
  opts: { detectEmails: boolean },
  skipSpans: Span[] = []
): Finding[] {
  const chars = Array.from(shadow);
  const handleChars = new Set(Array.from(kit.handle_chars));
  const found: Finding[] = [];
  const add = (kind: FindingKind, start: number, end: number) => {
    if (!skipSpans.some((s) => start < s.end && s.start < end)) {
      found.push({ kind, start, end, field: "body" });
    }
  };
  const triggers = new RegExp(
    `(?<![a-z0-9])(?:${[...kit.triggers]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join("|")})(?![a-z0-9])`,
    "g"
  );

  // Trigger occurrences as code-point spans. The text is scanned one line at a time (choice 7).
  const triggerSpans: Span[] = [];
  let lineStart = 0;
  while (lineStart <= chars.length) {
    let lineEnd = chars.indexOf("\n", lineStart);
    if (lineEnd < 0) {
      lineEnd = chars.length;
    }
    const line = chars.slice(lineStart, lineEnd).join("");
    const table: number[] = [];
    Array.from(line).forEach((ch, k) => {
      for (let unit = 0; unit < ch.length; unit++) {
        table.push(k);
      }
    });
    table.push(Array.from(line).length);
    for (const m of line.matchAll(triggers)) {
      const a = lineStart + (table[m.index] ?? 0);
      const b = lineStart + (table[m.index + m[0].length] ?? 0);
      triggerSpans.push({ start: a, end: b });
    }
    lineStart = lineEnd + 1;
  }

  const readToken = (from: number): number => {
    let k = from;
    while (k < chars.length && handleChars.has(chars[k] as string)) {
      k++;
    }
    return k;
  };

  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "@") {
      continue;
    }
    const tokenEnd = readToken(i + 1);
    const length = tokenEnd - (i + 1);
    if (isEmailShaped(chars, i)) {
      if (opts.detectEmails) {
        const span = emailSpan(chars, i);
        if (span !== null) {
          add("handle", span.start, span.end);
        }
      }
      continue;
    }
    if (length < kit.handle_min_length || length > kit.handle_max_length) {
      continue;
    }
    if (chars[tokenEnd] === ":" && isAlnum(chars[tokenEnd + 1])) {
      continue; // a Matrix mention, @user:server
    }
    if (
      chars.slice(i, i + kit.own_puppet_prefix.length).join("") ===
      kit.own_puppet_prefix
    ) {
      continue; // the school's own puppets
    }
    const windowStart = Math.max(0, i - kit.trigger_window);
    const hasTrigger = triggerSpans.some(
      (t) =>
        t.start >= windowStart &&
        t.end <= i &&
        !chars.slice(t.end, i).includes("\n")
    );
    add(hasTrigger ? "handle" : "handle_suspect", i, tokenEnd);
  }

  // H3: trigger, then a bare token.
  for (const trigger of triggerSpans) {
    let q = trigger.end;
    let consumed = false;
    for (let step = 0; step < 3; step++) {
      while (chars[q] === " " || chars[q] === "\t") {
        q++;
        consumed = true;
      }
      if (chars[q] === ":" || chars[q] === "-" || chars[q] === "=") {
        q++;
        consumed = true;
      } else if (
        chars[q] === "i" &&
        chars[q + 1] === "s" &&
        !isAlnum(chars[q + 2])
      ) {
        q += 2;
        consumed = true;
      } else {
        break;
      }
    }
    while (chars[q] === " " || chars[q] === "\t") {
      q++;
    }
    if (!consumed || !isAlnum(chars[q])) {
      continue;
    }
    let end = readToken(q);
    while (end > q && chars[end - 1] === ".") {
      end--;
    }
    const token = chars.slice(q, end).join("");
    const word = chars.slice(trigger.start, trigger.end).join("");
    const shaped = /[0-9_.]/.test(token) || kit.platform_words.includes(word);
    if (
      shaped &&
      token.length >= kit.handle_min_length &&
      token.length <= kit.handle_max_length &&
      !isAlnum(chars[readToken(q)])
    ) {
      add("handle", q, end);
    }
  }
  return dedupe(found);
}

function isEmailShaped(chars: string[], at: number): boolean {
  return at > 0 && EMAIL_LOCAL.test(chars[at - 1] as string);
}

function emailSpan(chars: string[], at: number): Span | null {
  let start = at;
  while (start > 0 && EMAIL_LOCAL.test(chars[start - 1] as string)) {
    start--;
  }
  let end = at + 1;
  while (end < chars.length && /[a-z0-9.-]/.test(chars[end] as string)) {
    end++;
  }
  while (end > at + 1 && /[.-]/.test(chars[end - 1] as string)) {
    end--;
  }
  const domain = chars.slice(at + 1, end).join("");
  return /\.[a-z]{2,}$/.test(domain) ? { start, end } : null;
}

function dedupe(found: Finding[]): Finding[] {
  const sorted = [...found].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Finding[] = [];
  for (const f of sorted) {
    const last = out[out.length - 1];
    if (last === undefined || f.start >= last.end) {
      out.push(f);
    }
  }
  return out;
}
