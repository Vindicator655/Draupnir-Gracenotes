// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { BENIGN_CORPUS } from "./benignCorpus";
import { detect } from "../moderation-kit";
import { buildExtracted } from "../moderation-kit/extract";
import { judgeUrl } from "../moderation-kit/links";
import { DEFAULT_DETECT_SETTINGS, Kit } from "../moderation-kit/types";

/** The part of vectors.json the check reads (the same file the module checks). */
export type VectorFile = {
  feed_fixture: { hosts: string[]; urls: string[]; age_hours: number };
  text_cases: {
    id: string;
    input: Record<string, string | undefined>;
    expect: {
      findings: { kind: string; start: number; end: number; field?: string }[];
      [masked: string]: unknown;
    };
  }[];
  link_cases: {
    id: string;
    url: string;
    visible_text?: string;
    expect: string;
  }[];
};

const MASKED_FIELDS = [
  "body",
  "new_body",
  "formatted_body",
  "new_formatted_body",
  "filename",
] as const;

/**
 * Runs every shared vector, and the one module-only allow-list case, against a
 * kit (the built-in one with a published ruleset merged in). Returns the id of
 * the first case that fails, or null. Never returns message text.
 */
export function checkKit(kit: Kit, vectors: VectorFile): string | null {
  try {
    for (const c of vectors.text_cases) {
      const r = detect(buildExtracted(c.input), {
        ...DEFAULT_DETECT_SETTINGS,
        kit,
      });
      const got = r.findings.map((f) =>
        f.field === "body"
          ? { kind: f.kind, start: f.start, end: f.end }
          : { kind: f.kind, start: f.start, end: f.end, field: f.field }
      );
      if (
        r.failed ||
        JSON.stringify(got) !== JSON.stringify(c.expect.findings)
      ) {
        return `text findings ${c.id}`;
      }
      for (const f of MASKED_FIELDS) {
        const want = c.expect[`masked_${f}`];
        if (want !== undefined && r.masked[f] !== want) {
          return `text masked ${c.id}`;
        }
      }
    }
    const fx = vectors.feed_fixture;
    const feeds = {
      hasHost: (h: string) => fx.hosts.includes(h),
      hasUrl: (u: string) => fx.urls.includes(u),
      ageHours: () => fx.age_hours,
    };
    for (const c of vectors.link_cases) {
      const v = judgeUrl(c.url, c.visible_text, kit, {
        allowHosts: [],
        blockHosts: [],
        policy: "allowlist",
        blockShorteners: true,
        feeds,
      });
      if (v !== c.expect) {
        return `link case ${c.id}`;
      }
    }
    const ok =
      "join https://zoom.us/j/9876543210 and https://www.youtube.com/watch?v=abc";
    if (
      detect(buildExtracted({ body: ok }), { ...DEFAULT_DETECT_SETTINGS, kit })
        .findings.length > 0
    ) {
      return "allow-list";
    }
    for (const line of BENIGN_CORPUS) {
      if (
        detect(buildExtracted({ body: line }), {
          ...DEFAULT_DETECT_SETTINGS,
          kit,
        }).findings.length > 0
      ) {
        return "benign corpus"; // ordinary chat must stay clean whatever was published
      }
    }
    return null;
  } catch {
    return "check error";
  }
}
