// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { Finding, Kit, Span } from "./types";

const DATE_SHAPE = /\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})/g;
const TIME_SHAPE = /\d{1,2}:\d{2}(?::\d{2})?/g;
const ALNUM = /[\p{L}\p{N}]/u;

const isDigit = (ch: string | undefined): boolean =>
  ch !== undefined && ch >= "0" && ch <= "9";
const isAlnum = (ch: string | undefined): boolean =>
  ch !== undefined && ALNUM.test(ch);

/** Maps a UTF-16 index of `chars.join("")` to the code-point index. */
function utf16ToCodePoint(chars: string[]): number[] {
  const table: number[] = [];
  chars.forEach((ch, i) => {
    for (let unit = 0; unit < ch.length; unit++) {
      table.push(i);
    }
  });
  table.push(chars.length);
  return table;
}

type Run = { start: number; end: number; plus: boolean };

/**
 * Finds phone numbers over the shadow text. Offsets are shadow code points
 * (detect() maps them back). A single left-to-right scanner: no nested
 * quantifier regexes run over user text, so the time is linear.
 */
export function findPhones(
  shadow: string,
  kit: Kit,
  opts: { strictNumbers: boolean; spelledDigits: boolean },
  skipSpans: Span[] = []
): Finding[] {
  const chars = Array.from(shadow);
  const blocked = timeMask(chars);
  const separators = new Set(kit.separators);
  const found: Finding[] = [];
  const add = (kind: "phone" | "phone_suspect", start: number, end: number) =>
    found.push({ kind, start, end, field: "body" });

  const isSeparator = (ch: string | undefined): boolean =>
    ch !== undefined && separators.has(ch);
  const isNumeric = (k: number): boolean =>
    isDigit(chars[k]) && blocked[k] !== true;
  const isLookalike = (ch: string | undefined): boolean =>
    ch !== undefined &&
    Object.prototype.hasOwnProperty.call(kit.lookalike_digits, ch);

  const build = (from: number, allowLookalike: boolean): number => {
    let end = from;
    let k = from;
    while (k < chars.length) {
      const ch = chars[k];
      if (isNumeric(k)) {
        end = k + 1;
        k++;
      } else if (
        allowLookalike &&
        isLookalike(ch) &&
        k === end &&
        (isNumeric(k + 1) || isLookalike(chars[k + 1]))
      ) {
        end = k + 1;
        k++;
      } else if (isSeparator(ch)) {
        let m = 0;
        while (isSeparator(chars[k + m])) {
          m++;
        }
        if (m > kit.max_separator_run || !isNumeric(k + m)) {
          break;
        }
        k += m;
      } else {
        break;
      }
    }
    while (end > from && isLookalike(chars[end - 1])) {
      end--;
    }
    return end;
  };

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    let from = i;
    if (ch === "+" && isNumeric(i + 1) && !isAlnum(chars[i - 1])) {
      from = i + 1;
    } else if (!isNumeric(i)) {
      i++;
      continue;
    }
    if (isAlnum(chars[from - 1]) && from === i) {
      // The digit is glued to a word: skip the whole digit stretch.
      i = Math.max(build(from, false), i + 1);
      continue;
    }
    let end = build(from, true);
    if (realDigits(chars, from, end) < kit.lookalike_min_real_digits) {
      end = build(from, false);
    }
    const afterEnds = isAlnum(chars[end]);
    if (!afterEnds) {
      const plus = from !== i;
      let start = plus ? i : from;
      if (
        !plus &&
        chars[from - 1] === "(" &&
        !isAlnum(chars[from - 2]) &&
        chars.slice(from, end).includes(")")
      ) {
        start = from - 1;
      }
      const run: Run = { start, end, plus };
      handleRun(chars, run, kit, skipSpans, add);
    }
    i = Math.max(end, i + 1);
  }

  if (opts.spelledDigits) {
    spelled(chars, kit, skipSpans).forEach((span) =>
      add("phone", span.start, span.end)
    );
  }
  return dedupe(found);
}

function timeMask(chars: string[]): boolean[] {
  const mask: boolean[] = [];
  const text = chars.join("");
  const table = utf16ToCodePoint(chars);
  for (const match of text.matchAll(TIME_SHAPE)) {
    const a = table[match.index] ?? 0;
    const b = table[match.index + match[0].length] ?? a;
    for (let k = a; k < b; k++) {
      mask[k] = true;
    }
  }
  return mask;
}

function realDigits(chars: string[], from: number, end: number): number {
  let n = 0;
  for (let k = from; k < end; k++) {
    if (isDigit(chars[k])) {
      n++;
    }
  }
  return n;
}

function digitsOf(text: string, kit: Kit): string {
  let out = "";
  for (const ch of text) {
    if (isDigit(ch)) {
      out += ch;
    } else if (Object.prototype.hasOwnProperty.call(kit.lookalike_digits, ch)) {
      out += kit.lookalike_digits[ch] ?? "";
    }
  }
  return out;
}

type Verdict = "phone" | "phone_suspect" | null;

function evaluate(digits: string, plus: boolean, kit: Kit): Verdict {
  const international = plus || digits.startsWith("00");
  const count =
    digits.startsWith("00") && !plus ? digits.length - 2 : digits.length;
  const full = (plus ? "+" : "") + digits;
  for (const prefix of ["", ...kit.india_prefixes]) {
    if (full.startsWith(prefix)) {
      const rest = full.slice(prefix.length);
      if (
        rest.length === 10 &&
        kit.india_first_digits.includes(rest[0] ?? "-") &&
        /^\d+$/.test(rest)
      ) {
        return "phone";
      }
    }
  }
  if (
    international &&
    count >= kit.r2_min_digits &&
    count <= kit.r2_max_digits
  ) {
    return "phone";
  }
  if (!international && /^[2-9]\d\d[2-9]\d\d\d{4}$/.test(digits)) {
    return "phone";
  }
  if (!plus && /^07\d{9}$/.test(digits)) {
    return "phone";
  }
  if (count >= kit.suspect_min_digits && count <= kit.suspect_max_digits) {
    return "phone_suspect";
  }
  return null;
}

function handleRun(
  chars: string[],
  run: Run,
  kit: Kit,
  skipSpans: Span[],
  add: (kind: "phone" | "phone_suspect", start: number, end: number) => void
): void {
  if (skipSpans.some((s) => run.start < s.end && s.start < run.end)) {
    return;
  }
  const text = chars.slice(run.start, run.end).join("");
  const whole = evaluate(digitsOf(text, kit), run.plus, kit);
  if (whole === "phone") {
    if (!guarded(chars, run.start, run.end, kit)) {
      add("phone", run.start, run.end);
    }
    return;
  }
  const dates = [...text.matchAll(DATE_SHAPE)];
  if (dates.length === 0) {
    if (whole !== null && !guarded(chars, run.start, run.end, kit)) {
      add(whole, run.start, run.end);
    }
    return;
  }
  // A date shape is cut out and the rest re-evaluated.
  let cursor = 0;
  const pieces: [number, number][] = [];
  for (const d of dates) {
    pieces.push([cursor, d.index]);
    cursor = d.index + d[0].length;
  }
  pieces.push([cursor, text.length]);
  for (const [a, b] of pieces) {
    let s = a;
    let e = b;
    while (s < e && !/[0-9]/.test(text[s] ?? "")) {
      s++;
    }
    while (e > s && !/[0-9]/.test(text[e - 1] ?? "")) {
      e--;
    }
    if (s >= e) {
      continue;
    }
    const plus = run.plus && a === 0;
    const verdict = evaluate(digitsOf(text.slice(s, e), kit), plus, kit);
    const start = run.start + s;
    const end = run.start + e;
    if (verdict !== null && !guarded(chars, start, end, kit)) {
      add(verdict, plus ? run.start : start, end);
    }
  }
}

/** True when a false-positive guard says the run is not a phone number. */
function guarded(
  chars: string[],
  start: number,
  end: number,
  kit: Kit
): boolean {
  const guards = kit.phone_guards;
  const before = chars.slice(Math.max(0, start - 60), start).join("");
  const lead = before.toLowerCase();
  for (const marker of guards.currency_markers) {
    const at = lead.lastIndexOf(marker);
    if (at < 0 || lead.length - (at + marker.length) > guards.currency_window) {
      continue;
    }
    if (!/[a-z]/.test(marker) || !/[a-z]/.test(lead[at - 1] ?? "")) {
      return true;
    }
  }
  const groups = chars
    .slice(start, end)
    .join("")
    .split(/[^0-9]+/)
    .filter((g) => g.length > 0)
    .map((g) => g.length);
  const grouped = guards.meeting_groupings.some(
    (g) => g.length === groups.length && g.every((n, k) => n === groups[k])
  );
  if (!grouped) {
    return false;
  }
  for (const word of guards.meeting_words) {
    let at = lead.lastIndexOf(word);
    while (at >= 0) {
      const gap = lead.length - (at + word.length);
      if (gap <= guards.meeting_window && !/[a-z]/.test(lead[at - 1] ?? "")) {
        return true;
      }
      at = at === 0 ? -1 : lead.lastIndexOf(word, at - 1);
    }
  }
  return false;
}

type Token = { text: string; start: number; end: number };

function spelled(chars: string[], kit: Kit, skipSpans: Span[]): Span[] {
  const gapChars = new Set(kit.spelled_separators);
  const tokens: Token[] = [];
  let k = 0;
  while (k < chars.length) {
    if (/[a-z0-9]/.test(chars[k] ?? "")) {
      const start = k;
      while (k < chars.length && /[a-z0-9]/.test(chars[k] ?? "")) {
        k++;
      }
      tokens.push({ text: chars.slice(start, k).join(""), start, end: k });
    } else {
      k++;
    }
  }
  const out: Span[] = [];
  let chain: {
    start: number;
    end: number;
    tokens: number;
    words: number;
  } | null = null;
  const flush = () => {
    if (
      chain !== null &&
      chain.tokens >= kit.spelled_min_tokens &&
      chain.words >= kit.spelled_min_words &&
      !skipSpans.some(
        (s) => chain !== null && chain.start < s.end && s.start < chain.end
      )
    ) {
      out.push({ start: chain.start, end: chain.end });
    }
    chain = null;
  };
  const joined = (a: Token, b: Token): boolean => {
    const gap = b.start - a.end;
    return (
      gap > 0 &&
      gap <= 3 &&
      chars.slice(a.end, b.start).every((ch) => gapChars.has(ch))
    );
  };
  const digitValue = (t: Token): { isWord: boolean } | null => {
    if (t.text.length === 1 && isDigit(t.text)) {
      return { isWord: false };
    }
    return Object.prototype.hasOwnProperty.call(kit.digit_words, t.text)
      ? { isWord: true }
      : null;
  };
  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t] as Token;
    const previous = tokens[t - 1];
    if (chain !== null && previous !== undefined && !joined(previous, token)) {
      flush();
    }
    let weight = 1;
    let item: Token = token;
    let value = digitValue(token);
    const repeat = Object.prototype.hasOwnProperty.call(
      kit.digit_repeaters,
      token.text
    )
      ? (kit.digit_repeaters[token.text] ?? 1)
      : 0;
    if (repeat > 0) {
      const next = tokens[t + 1];
      const nextValue = next !== undefined ? digitValue(next) : null;
      if (next !== undefined && nextValue !== null && joined(token, next)) {
        weight = repeat;
        value = nextValue;
        item = { text: next.text, start: token.start, end: next.end };
        t++;
      } else {
        value = null;
      }
    }
    if (value === null) {
      flush();
      continue;
    }
    if (chain === null) {
      chain = { start: item.start, end: item.end, tokens: 0, words: 0 };
    }
    chain.end = item.end;
    chain.tokens += weight;
    chain.words += value.isWord ? weight : 0;
  }
  flush();
  return out;
}

/** Sorted, non-overlapping: the longer finding wins, a phone beats a suspect. */
function dedupe(found: Finding[]): Finding[] {
  const sorted = [...found].sort(
    (a, b) =>
      a.start - b.start ||
      b.end - a.end ||
      (a.kind === "phone" ? -1 : 1) - (b.kind === "phone" ? -1 : 1)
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
