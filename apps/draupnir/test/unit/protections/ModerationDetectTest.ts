// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { detect } from "../../../src/protections/moderation-kit";
import { buildExtracted } from "../../../src/protections/moderation-kit/extract";
import { DEFAULT_DETECT_SETTINGS } from "../../../src/protections/moderation-kit/types";

const run = (body: string, settings = DEFAULT_DETECT_SETTINGS) =>
  detect(buildExtracted({ body }), settings);

describe("ModerationDetectTest", function () {
  it("detect never throws on null bytes, lone surrogates, 1 MB of one character, or a formatted body of 10,000 nested tags", function () {
    for (const body of [
      "a\u0000b 9876543210",
      "x\ud800y\udc00z",
      "9".repeat(1_000_000),
    ]) {
      const result = run(body);
      expect(typeof result.failed).toBe("boolean");
    }
    expect(run("a".repeat(1_000_000)).truncated).toBe(true);
    const nested =
      "<b>".repeat(10_000) + '<a href="https://evil.example/x">x</a>';
    const result = detect(
      buildExtracted({ body: "x", formatted_body: nested }),
      DEFAULT_DETECT_SETTINGS
    );
    expect(result.failed).toBe(false);
    expect(result.parseFailed).toBe(true);
  });
  it("a thrown error inside a rule returns failed true and no findings", function () {
    const result = detect(
      buildExtracted({ body: "call 9876543210" }),
      DEFAULT_DETECT_SETTINGS,
      null,
      {
        beforeRules: () => {
          throw new Error("boom");
        },
      }
    );
    expect(result.failed).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.masked.body).toBe("call 9876543210");
  });
  it("two findings that overlap keep the outer", function () {
    const result = run("chat on wa.me/919876543210 ok");
    expect(result.kinds).toEqual(["social_link"]);
  });
  it("settings off: detectPhones false removes phone and phone_suspect only", function () {
    const off = { ...DEFAULT_DETECT_SETTINGS, detectPhones: false };
    expect(
      run("call 9876543210 ref 1234567890123 @cool_one dm me", off).kinds
    ).toEqual(["handle_suspect"]);
    expect(run("call 9876543210 https://example.org/p", off).kinds).toEqual([
      "unknown_link",
    ]);
  });
  it("strictNumbers masks phone_suspect and nothing else changes", function () {
    const strict = { ...DEFAULT_DETECT_SETTINGS, strictNumbers: true };
    expect(run("ref 1234567890123 end", strict).masked.body).toBe(
      "ref [contact details removed] end"
    );
    expect(run("thanks @teacher7 bye", strict).masked.body).toBe(
      "thanks @teacher7 bye"
    );
  });
  it("a message with ten numbers is masked right to left and every offset is right", function () {
    const numbers = Array.from({ length: 10 }, (_, i) => `98765432${i}0`);
    const body = numbers.map((n) => `call ${n}`).join(" or ");
    const result = run(body);
    expect(result.findings).toHaveLength(10);
    for (const f of result.findings) {
      expect(Array.from(body).slice(f.start, f.end).join("")).toMatch(
        /^98765432\d0$/
      );
    }
    expect(result.masked.body).toBe(
      Array.from({ length: 10 }, () => "call [contact details removed]").join(
        " or "
      )
    );
  });
  it("ten thousand random printable strings produce no exception and finish in under 3 seconds in total", function () {
    let seed = 12345;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    const alphabet =
      "0123456789 +-.()@:/_abcdefghijklmnopqrstuvwxyzINSTAdmeoO\n,९８";
    const started = Date.now();
    for (let i = 0; i < 10_000; i++) {
      let text = "";
      const length = next() % 60;
      for (let k = 0; k < length; k++) {
        text += alphabet[next() % alphabet.length] ?? "";
      }
      expect(run(text).failed).toBe(false);
    }
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
