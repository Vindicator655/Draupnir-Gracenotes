// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { compiledFor } from "./compiled";
import { FeedLookup, Kit, Span } from "./types";

export type Verdict =
  | "allow"
  | "block_social"
  | "block_shortener"
  | "block_feed"
  | "block_unknown"
  | "block_mismatch"
  | "block_scheme"
  | "block_host_form";

export type JudgeContext = {
  allowHosts: string[];
  blockHosts: string[];
  policy: "allowlist" | "blocklist_only";
  blockShorteners: boolean;
  feeds: FeedLookup | null;
};

const TRAILING = new Set([
  ".",
  ",",
  ";",
  ":",
  "!",
  "?",
  ")",
  "]",
  "}",
  "'",
  '"',
]);

const hostMatches = (host: string, entry: string): boolean =>
  host === entry || host.endsWith(`.${entry}`);

type Parsed =
  | { kind: "ok"; host: string; path: string }
  | { kind: "bad"; verdict: "block_scheme" | "block_host_form" };

function parseUrl(url: string, kit: Kit): Parsed {
  let rest = url.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(rest);
  if (
    scheme !== null &&
    !/^\d+(?:[/?#]|$)/.test(rest.slice(scheme[0].length))
  ) {
    if (!kit.scheme_allow.includes((scheme[1] as string).toLowerCase())) {
      return { kind: "bad", verdict: "block_scheme" };
    }
    rest = rest.slice(scheme[0].length);
  }
  rest = rest.replace(/^[/\\]{2}/, "");
  // A backslash ends the authority, as a browser reads it for web schemes. Other
  // readers do not agree, so a URL where it is what ends the authority is
  // refused as a host form rather than judged by the browser reading.
  const cut = rest.search(/[/\\?#]/);
  if (cut >= 0 && rest[cut] === "\\") {
    return { kind: "bad", verdict: "block_host_form" };
  }
  const authority = cut < 0 ? rest : rest.slice(0, cut);
  const path = (cut < 0 ? "" : rest.slice(cut)).toLowerCase();
  if (authority.includes("@") || authority.startsWith("[")) {
    return { kind: "bad", verdict: "block_host_form" };
  }
  const split = /^(.*?)(?::(\d*))?$/.exec(authority);
  const host = (split?.[1] ?? "").toLowerCase().replace(/\.$/, "");
  const port = split?.[2];
  if (
    port !== undefined &&
    port !== "" &&
    !kit.allowed_ports.includes(Number(port))
  ) {
    return { kind: "bad", verdict: "block_host_form" };
  }
  if (
    !/^[a-z0-9.-]+$/.test(host) ||
    (port !== undefined && !/^\d*$/.test(port)) ||
    host === "" ||
    /^\d+(?:\.\d+){0,3}$/.test(host) ||
    /^0x[0-9a-f]+$/.test(host) ||
    host.split(".").some((label) => label.startsWith("xn--"))
  ) {
    // ponytail: every punycode label is refused (homoglyph risk); decode-and-compare if real IDN hosts matter
    return { kind: "bad", verdict: "block_host_form" };
  }
  return { kind: "ok", host, path };
}

/** The spec's link policy, first match wins. Hosts are never fetched or expanded. */
export function judgeUrl(
  url: string,
  visibleText: string | undefined,
  kit: Kit,
  ctx: JudgeContext
): Verdict {
  const parsed = parseUrl(url, kit);
  if (parsed.kind === "bad") {
    return parsed.verdict;
  }
  const { host, path } = parsed;
  if (visibleText !== undefined && isMismatch(visibleText, host, kit)) {
    return "block_mismatch";
  }
  if (ctx.feeds !== null) {
    const labels = host.split(".");
    const parents = labels.map((_, k) => labels.slice(k).join("."));
    if (
      ctx.feeds.hasUrl(url.trim()) ||
      parents.some((h) => ctx.feeds?.hasHost(h))
    ) {
      return "block_feed";
    }
  }
  if (ctx.blockHosts.some((h) => hostMatches(host, h.toLowerCase()))) {
    return "block_unknown";
  }
  const onPath = (table: Record<string, string[]>): boolean =>
    Object.entries(table).some(
      ([h, prefixes]) =>
        hostMatches(host, h) && prefixes.some((p) => path.startsWith(p))
    );
  if (
    kit.social_hosts.some((h) => hostMatches(host, h)) ||
    onPath(kit.social_path_hosts)
  ) {
    return "block_social";
  }
  if (
    ctx.blockShorteners &&
    kit.shortener_hosts.some((h) => hostMatches(host, h))
  ) {
    return "block_shortener";
  }
  const allowed = [
    ...kit.allow_hosts,
    ...ctx.allowHosts.map((h) => h.toLowerCase()),
  ]
    .filter((h) => hostMatches(host, h))
    .map((h) => h.length);
  const blocked = (kit.blocked_hosts ?? [])
    .filter((h) => hostMatches(host, h))
    .map((h) => h.length);
  // A published blocked host: the more specific entry wins, a tie is refused.
  if (blocked.length > 0 && Math.max(...blocked) >= Math.max(-1, ...allowed)) {
    return "block_unknown";
  }
  if (allowed.length > 0 || onPath(kit.allow_path_hosts)) {
    return "allow";
  }
  return ctx.policy === "blocklist_only" ? "allow" : "block_unknown";
}

function isMismatch(visibleText: string, hrefHost: string, kit: Kit): boolean {
  const lowered = visibleText.toLowerCase();
  const first = findLinksInText(lowered, kit)[0];
  if (first === undefined) {
    return false;
  }
  const shown = parseUrl(
    Array.from(lowered).slice(first.start, first.end).join(""),
    kit
  );
  if (shown.kind !== "ok") {
    // Fail closed: a visible URL that cannot be read cannot be shown to match.
    return true;
  }
  const a = shown.host.replace(/^www\./, "");
  const b = hrefHost.replace(/^www\./, "");
  return !(a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));
}

/** Matrix ids and aliases (@u:server, #r:server) are not links. */
const MATRIX_ID = /[@#!+$][a-z0-9._=/-]+:[a-z0-9.-]+(?::\d+)?/g;

/**
 * Web-scheme URLs, `www.` hosts and bare hosts whose last label is in the closed
 * `tlds` list, as shadow code-point spans. `class.in` is found on purpose (a
 * pinned false positive). A bare host right after "@" is an email, not a link.
 */
export function findLinksInText(shadow: string, kit: Kit): Span[] {
  const table: number[] = [];
  const chars = Array.from(shadow);
  chars.forEach((ch, k) => {
    for (let unit = 0; unit < ch.length; unit++) {
      table.push(k);
    }
  });
  table.push(chars.length);

  const patterns = compiledFor(kit).links;
  const matrix: Span[] = [];
  for (const m of shadow.matchAll(MATRIX_ID)) {
    matrix.push({
      start: table[m.index] ?? 0,
      end: table[m.index + m[0].length] ?? 0,
    });
  }
  const spans: Span[] = [];
  const overlaps = (a: Span, list: Span[]): boolean =>
    list.some((b) => a.start < b.end && b.start < a.end);
  patterns.forEach((pattern, index) => {
    for (const m of shadow.matchAll(pattern)) {
      let end = m.index + m[0].length;
      // Count the parentheses once and decrement while trimming: linear time.
      const open = m[0].split("(").length - 1;
      let close = m[0].split(")").length - 1;
      while (end > m.index && TRAILING.has(shadow[end - 1] as string)) {
        if (shadow[end - 1] === ")") {
          if (close <= open) {
            break;
          }
          close--;
        }
        end--;
      }
      const span = { start: table[m.index] ?? 0, end: table[end] ?? 0 };
      if (span.end <= span.start || overlaps(span, spans)) {
        continue;
      }
      if (index === 2 && overlaps(span, matrix)) {
        continue;
      }
      spans.push(span);
    }
  });
  return spans.sort((a, b) => a.start - b.start);
}
