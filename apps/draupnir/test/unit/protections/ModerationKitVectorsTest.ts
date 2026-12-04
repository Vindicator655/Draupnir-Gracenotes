// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { detect } from "../../../src/protections/moderation-kit";
import { judgeUrl } from "../../../src/protections/moderation-kit/links";
import { kit } from "../../../src/protections/moderation-kit/kit";
import { buildExtracted } from "../../../src/protections/moderation-kit/extract";
import { DEFAULT_DETECT_SETTINGS } from "../../../src/protections/moderation-kit/types";
import { loadVectors } from "./moderation-kit-fixtures";

const vectors = loadVectors();
const feedFixture = {
  hasHost: (h: string) => vectors.feed_fixture.hosts.includes(h),
  hasUrl: (u: string) => vectors.feed_fixture.urls.includes(u),
  ageHours: () => vectors.feed_fixture.age_hours,
};

describe("ModerationKitVectorsTest", function () {
  it("vectors.json has the version the detector supports", function () {
    expect(vectors.version).toBe(1);
    expect(kit.version).toBe(1);
  });
  for (const testCase of vectors.text_cases) {
    it(testCase.id, function () {
      const result = detect(
        buildExtracted(testCase.input),
        DEFAULT_DETECT_SETTINGS
      );
      expect(result.failed).toBe(false);
      expect(
        result.findings.map((f) =>
          f.field === "body"
            ? { kind: f.kind, start: f.start, end: f.end }
            : { kind: f.kind, start: f.start, end: f.end, field: f.field }
        )
      ).toEqual(testCase.expect.findings);
      expect(result.masked.body).toBe(testCase.expect["masked_body"]);
      for (const field of [
        "new_body",
        "formatted_body",
        "new_formatted_body",
        "filename",
      ] as const) {
        const expected = testCase.expect[`masked_${field}`];
        if (expected !== undefined) {
          expect(result.masked[field]).toBe(expected);
        }
      }
    });
  }
  for (const linkCase of vectors.link_cases) {
    it(linkCase.id, function () {
      expect(
        judgeUrl(linkCase.url, linkCase.visible_text, kit, {
          allowHosts: [],
          blockHosts: [],
          policy: "allowlist",
          blockShorteners: true,
          feeds: feedFixture,
        })
      ).toBe(linkCase.expect);
    });
  }
});
