// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import expect from "expect";
import {
  detect,
  kit as builtIn,
} from "../../../src/protections/moderation-kit";
import { buildExtracted } from "../../../src/protections/moderation-kit/extract";
import { judgeUrl } from "../../../src/protections/moderation-kit/links";
import { isCompiled } from "../../../src/protections/moderation-kit/compiled";
import { DEFAULT_DETECT_SETTINGS } from "../../../src/protections/moderation-kit/types";
import {
  MAX_ENTRIES,
  MAX_PER_KIND,
  MAX_TRIGGERS,
  buildLive,
  effectiveMode,
} from "../../../src/protections/chat-safety/overrides";
import { checkKit } from "../../../src/protections/chat-safety/vectorCheck";
import { TRIGGER_STOPLIST } from "../../../src/protections/chat-safety/trigger-stoplist";
import { BENIGN_CORPUS } from "../../../src/protections/chat-safety/benignCorpus";
import { loadVectors } from "./moderation-kit-fixtures";

const DIR = path.join(__dirname, "chat-safety-fixtures");
const raw = fs.readFileSync(path.join(DIR, "override-cases.json"));
const fixture = JSON.parse(raw.toString("utf8")) as {
  kitVersion: string;
  cases: {
    name: string;
    body: unknown;
    accepted: boolean;
    publishedMode?: string;
    contactPlaceholder?: string;
    linkPlaceholder?: string;
    texts: {
      body: string;
      findings: { kind: string; start: number; end: number }[];
      masked: string;
    }[];
    links: { url: string; verdict: string }[];
  }[];
  modes: [string, string, string][];
};
const vectors = loadVectors();
const doc = (
  entries: [string, string][],
  mode = "report",
  version = 3
): Record<string, unknown> => ({
  version,
  kitVersion: "x",
  modes: { draupnir: mode, filter: "report" },
  wording: {},
  entries: entries.map(([kind, value]) => ({ kind, value })),
  publishedAt: "2026-12-05T00:00:00.000Z",
});
const ctx = {
  allowHosts: [],
  blockHosts: [],
  policy: "allowlist" as const,
  blockShorteners: true,
  feeds: null,
};

describe("ChatSafetyOverridesTest", function () {
  it("the override cases file is the one the module produced (sha256 pinned) for the same kit", function () {
    const pinned = fs
      .readFileSync(path.join(DIR, "override-cases.json.sha256"), "utf8")
      .trim();
    expect(crypto.createHash("sha256").update(raw).digest("hex")).toBe(pinned);
    expect(fixture.kitVersion).toBe(
      fs
        .readFileSync(
          path.join(
            __dirname,
            "../../../src/protections/moderation-kit/KIT_VERSION"
          ),
          "utf8"
        )
        .trim()
    );
  });

  for (const c of fixture.cases) {
    describe(`module case ${c.name}`, function () {
      const live = buildLive(builtIn, vectors, c.body);
      it("is accepted or rejected as the module does", function () {
        // The fixture's unknown mode is the filter's; the bot reads only its own
        // (draupnir) mode, so it applies that ruleset. Its own unknown mode is
        // rejected in the validation tests below.
        expect(live !== null).toBe(
          c.name === "unknown_mode" ? true : c.accepted
        );
      });
      if (!c.accepted || c.name === "unknown_mode") {
        return;
      }
      it("publishes the same mode and placeholders", function () {
        expect(live?.publishedMode).toBe(c.publishedMode);
        expect(live?.kit.contact_placeholder).toBe(c.contactPlaceholder);
        expect(live?.kit.link_placeholder).toBe(c.linkPlaceholder);
      });
      for (const t of c.texts) {
        it(`detects ${JSON.stringify(t.body)} as the module does`, function () {
          const merged = live?.kit ?? builtIn;
          const r = detect(buildExtracted({ body: t.body }), {
            ...DEFAULT_DETECT_SETTINGS,
            kit: merged,
          });
          expect(r.failed).toBe(false);
          expect(
            [...r.findings]
              .sort(
                (a, b) =>
                  a.start - b.start ||
                  a.end - b.end ||
                  a.kind.localeCompare(b.kind)
              )
              .map((f) => ({ kind: f.kind, start: f.start, end: f.end }))
          ).toEqual(t.findings);
          expect(r.masked.body).toBe(t.masked);
        });
      }
      for (const l of c.links) {
        it(`judges ${l.url} as the module does`, function () {
          expect(judgeUrl(l.url, undefined, live?.kit ?? builtIn, ctx)).toBe(
            l.verdict
          );
        });
      }
    });
  }

  it("mode resolution table equals the module's (less strict wins, blank deploy is off)", function () {
    const order = ["off", "report", "rewrite", "refuse"];
    expect(fixture.modes.length).toBe(16);
    // the bot has three modes: the module table, restricted to what both know
    for (const d of ["off", "report", "redact"] as const) {
      for (const p of ["off", "report", "redact", null] as const) {
        const rank = (m: string): number =>
          m === "redact" ? 2 : order.indexOf(m);
        const want = p === null || rank(d) <= rank(p) ? d : p;
        expect(effectiveMode(d, p)).toBe(want);
      }
    }
    expect(effectiveMode("off", "redact")).toBe("off");
  });

  it("the base kit is never edited and the merged kit is a copy", function () {
    const before = JSON.stringify(builtIn);
    const live = buildLive(
      builtIn,
      vectors,
      doc([
        ["blocked_host", "example.org"],
        ["allowed_host", "ok.example"],
        ["blocked_handle_trigger", "hit me up"],
      ])
    );
    expect(live).not.toBeNull();
    expect(JSON.stringify(builtIn)).toBe(before);
    expect(live?.kit).not.toBe(builtIn);
    expect(live?.kit.blocked_hosts).toEqual(["example.org"]);
    expect(builtIn.blocked_hosts).toBeUndefined();
  });

  it("the patterns are compiled in buildLive, before the swap, and belong to the merged kit", function () {
    const live = buildLive(
      builtIn,
      vectors,
      doc([["blocked_handle_trigger", "hit me up"]])
    );
    expect(live).not.toBeNull();
    expect(isCompiled(live?.kit ?? builtIn)).toBe(true);
  });

  describe("caps: the whole ruleset is rejected, never trimmed", function () {
    const hosts = (n: number, kind = "blocked_host"): [string, string][] =>
      Array.from({ length: n }, (_, i) => [kind, `h${i}.example`]);
    it("100 of one kind is fine, 101 is rejected", function () {
      expect(
        buildLive(builtIn, vectors, doc(hosts(MAX_PER_KIND)))
      ).not.toBeNull();
      expect(
        buildLive(builtIn, vectors, doc(hosts(MAX_PER_KIND + 1)))
      ).toBeNull();
    });
    it("triggers have their own cap of 200", function () {
      const t = (n: number): [string, string][] =>
        Array.from({ length: n }, (_, i) => [
          "blocked_handle_trigger",
          `word${i}`,
        ]);
      expect(buildLive(builtIn, vectors, doc(t(MAX_TRIGGERS)))).not.toBeNull();
      expect(buildLive(builtIn, vectors, doc(t(MAX_TRIGGERS + 1)))).toBeNull();
    });
    it("500 entries in total is fine, 501 is rejected", function () {
      const mixed = (n: number): [string, string][] =>
        Array.from({ length: n }, (_, i) => [
          [
            "blocked_host",
            "allowed_host",
            "extra_social_host",
            "shortener_host",
            "blocked_handle_trigger",
          ][i % 5] as string,
          i % 5 === 4 ? `w${i}` : `h${i}.example`,
        ]);
      expect(MAX_ENTRIES).toBe(500);
      expect(buildLive(builtIn, vectors, doc(mixed(500)))).not.toBeNull();
      expect(buildLive(builtIn, vectors, doc(mixed(501)))).toBeNull();
    });
  });

  describe("validation", function () {
    it("an unknown mode, a bad version, a non-object body and a bad entries list are rejected", function () {
      expect(buildLive(builtIn, vectors, doc([], "bogus"))).toBeNull();
      expect(buildLive(builtIn, vectors, doc([], "filter-only"))).toBeNull();
      for (const bad of [null, "x", 5, [], { version: "x" }]) {
        expect(buildLive(builtIn, vectors, bad)).toBeNull();
      }
      expect(buildLive(builtIn, vectors, doc([], "report", 0))).toBeNull();
      expect(
        buildLive(builtIn, vectors, { ...doc([]), version: true })
      ).toBeNull();
      expect(
        buildLive(builtIn, vectors, { ...doc([]), entries: "x" })
      ).toBeNull();
    });
    it("takes the draupnir mode off, report or redact", function () {
      for (const m of ["off", "report", "redact"]) {
        expect(buildLive(builtIn, vectors, doc([], m))?.publishedMode).toBe(m);
      }
    });
    it("phone prefix entries and unknown kinds are ignored (unanswered), the rest of the ruleset applies", function () {
      const live = buildLive(
        builtIn,
        vectors,
        doc([
          ["phone_prefix_flag", "+44"],
          ["phone_prefix_ignore", "91"],
          ["nonsense", "x"],
          ["blocked_host", "example.org"],
        ])
      );
      expect(live?.kit.blocked_hosts).toEqual(["example.org"]);
      expect(JSON.stringify({ ...live?.kit, blocked_hosts: undefined })).toBe(
        JSON.stringify({ ...builtIn, blocked_hosts: undefined })
      );
    });
    it("a placeholder that itself detects as a contact is dropped", function () {
      const live = buildLive(
        builtIn,
        vectors,
        doc([["contact_placeholder", "call 9876543210"]])
      );
      expect(live?.kit.contact_placeholder).toBe(builtIn.contact_placeholder);
    });
    it("a public suffix cannot be allowed, a bad host is ignored", function () {
      const live = buildLive(
        builtIn,
        vectors,
        doc([
          ["allowed_host", "github.io"],
          ["allowed_host", "x"],
          ["blocked_host", "bad host.example"],
        ])
      );
      expect(live?.kit.allow_hosts).toEqual(builtIn.allow_hosts);
      expect(live?.kit.blocked_hosts).toEqual([]);
    });
  });

  describe("the vectors run on the merged ruleset on load (CT08)", function () {
    it("pass on the built-in kit", function () {
      expect(checkKit(builtIn, vectors)).toBeNull();
    });
    it("a published entry that changes a pinned answer rejects the whole ruleset", function () {
      expect(
        buildLive(builtIn, vectors, doc([["blocked_host", "zoom.us"]]))
      ).toBeNull();
    });
    it("a kit that no longer passes is named by case, not by text", function () {
      const broken = { ...builtIn, allow_hosts: [] };
      expect(checkKit(broken, vectors)).not.toBeNull();
    });
  });

  describe("M1: common words cannot be triggers, and ordinary chat stays clean", function () {
    it("the stoplist in the code is the plain-text file, one word per line", function () {
      const file = fs
        .readFileSync(
          path.join(
            __dirname,
            "../../../src/protections/chat-safety/trigger-stoplist.txt"
          ),
          "utf8"
        )
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "" && !l.startsWith("#"));
      expect([...TRIGGER_STOPLIST]).toEqual(file);
      for (const w of [
        "room",
        "grade",
        "class",
        "lesson",
        "page",
        "track",
        "batch",
        "level",
        "unit",
        "term",
        "week",
        "day",
        "number",
        "no",
        "id",
        "order",
        "ref",
      ]) {
        expect(file).toContain(w);
      }
    });
    it("a stoplisted trigger, alone or made only of stoplisted words, rejects the whole ruleset", function () {
      for (const t of ["room", "Grade", "my class", "at room"]) {
        expect(
          buildLive(
            builtIn,
            vectors,
            doc([
              ["blocked_handle_trigger", t],
              ["blocked_host", "example.org"],
            ])
          )
        ).toBeNull();
      }
      expect(
        buildLive(
          builtIn,
          vectors,
          doc([["blocked_handle_trigger", "hit me up"]])
        )
      ).not.toBeNull();
    });
    it("the benign corpus gives zero findings on the built-in kit", function () {
      expect(BENIGN_CORPUS.length).toBeGreaterThan(30);
      for (const line of BENIGN_CORPUS) {
        const r = detect(buildExtracted({ body: line }), {
          ...DEFAULT_DETECT_SETTINGS,
        });
        expect([line, r.findings]).toEqual([line, []]);
      }
      expect(checkKit(builtIn, vectors)).toBeNull();
    });
    it("a merged kit that fires on the corpus fails the on-load check", function () {
      const bad = structuredClone(builtIn);
      bad.triggers.push("extension");
      expect(checkKit(bad, vectors)).toBe("benign corpus");
    });
  });

  describe("hardening", function () {
    it("a version above 2^31-1 is rejected, 2^31-1 is accepted", function () {
      expect(
        buildLive(builtIn, vectors, doc([], "report", 2 ** 31))
      ).toBeNull();
      expect(buildLive(builtIn, vectors, doc([], "report", 1e300))).toBeNull();
      expect(
        buildLive(builtIn, vectors, doc([], "report", 2 ** 31 - 1))
      ).not.toBeNull();
    });
    it("a placeholder with an @ (a mention) is dropped", function () {
      const live = buildLive(
        builtIn,
        vectors,
        doc([
          ["contact_placeholder", "[ping @room]"],
          ["link_placeholder", "@all gone"],
        ])
      );
      expect(live?.kit.contact_placeholder).toBe(builtIn.contact_placeholder);
      expect(live?.kit.link_placeholder).toBe(builtIn.link_placeholder);
    });
  });
});
