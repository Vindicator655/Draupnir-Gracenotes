// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { detect } from "../../../src/protections/moderation-kit";
import { buildExtracted } from "../../../src/protections/moderation-kit/extract";
import { DEFAULT_DETECT_SETTINGS } from "../../../src/protections/moderation-kit/types";

const BUDGET_MS = 1000;
const SIZE = 60 * 1024;

function timed(text: string, field: "body" | "formatted_body" = "body") {
  const started = Date.now();
  const result = detect(
    buildExtracted({ [field]: text }),
    DEFAULT_DETECT_SETTINGS
  );
  return { ms: Date.now() - started, result };
}

describe("ModerationHostileInputTest", function (this: Mocha.Suite) {
  this.timeout(120_000);
  const shapes: Record<string, string> = {
    "ig then spaces": "ig" + " ".repeat(SIZE - 2),
    "ig then tabs": "ig" + "\t".repeat(SIZE - 2),
    "trigger and colon runs": "ig:".repeat(SIZE / 3),
    "ig with space-colon pairs": "ig : ".repeat(SIZE / 5),
    "many @abc tokens": "@abc ".repeat(SIZE / 5),
    "many triggers then @": "ig ".repeat(SIZE / 6) + "@abc ".repeat(SIZE / 12),
    "trigger @token pairs": "ig @abc ".repeat(SIZE / 8),
    "url and @token pairs": "a.com @abc ".repeat(SIZE / 11),
    "many urls": "a.com ".repeat(SIZE / 6),
    "many https urls": "https://a.example/x ".repeat(SIZE / 20),
    "many www urls": "www.a.com ".repeat(SIZE / 10),
    "many phones": "9876543210 ".repeat(SIZE / 11),
    "many digit groups": "98 76 54 32 10 ".repeat(SIZE / 15),
    "many hyphen digits": "9-8-7-6-5-4-3-2-1-0-".repeat(SIZE / 20),
    "many matrix ids": "@a:b.c ".repeat(SIZE / 7),
    "many dots": "a.".repeat(SIZE / 2),
    "many open parens": "(".repeat(SIZE),
    "many zero widths": "9​".repeat(SIZE / 2),
  };
  for (const [name, text] of Object.entries(shapes)) {
    it(`${name}: under ${BUDGET_MS} ms`, function () {
      const { ms, result } = timed(text);
      expect(result.failed).toBe(false);
      expect(ms).toBeLessThan(BUDGET_MS);
    });
  }
  it("a formatted body of many anchors: under the budget", function () {
    const { ms } = timed(
      '<a href="https://a.example/">x</a>'.repeat(30),
      "formatted_body"
    );
    expect(ms).toBeLessThan(BUDGET_MS);
  });
  it("a field over the 64 KiB cap is a finding (the first 64 KiB is judged, the rest is not trusted)", function () {
    const { result } = timed("a".repeat(64 * 1024 + 1));
    expect(result.truncated).toBe(true);
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.masked.body).not.toContain("aaaa");
  });
  for (const [label, gap] of [
    ["20 spaces", " ".repeat(20)],
    ["20 tabs", "\t".repeat(20)],
    ["a 500-space gap", " ".repeat(500)],
  ] as const) {
    it(`a handle after a trigger and ${label} is still found as a bare token`, function () {
      const { result } = timed(`my ig${gap}amy_88 thanks`);
      expect(result.kinds).toContain("handle");
    });
  }
  it("trigger, 20 spaces, colon, 20 tabs, handle is found", function () {
    const { result } = timed(`ig${" ".repeat(20)}:${"\t".repeat(20)}amy_88`);
    expect(result.kinds).toContain("handle");
  });
});
