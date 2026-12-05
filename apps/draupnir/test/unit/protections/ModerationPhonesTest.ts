// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { findPhones } from "../../../src/protections/moderation-kit/phones";
import { normalise } from "../../../src/protections/moderation-kit/normalise";
import { kit } from "../../../src/protections/moderation-kit/kit";
import { FindingKind } from "../../../src/protections/moderation-kit/types";

const defaults = { strictNumbers: false, spelledDigits: true };

function run(text: string, skipSpans: { start: number; end: number }[] = []) {
  const { shadow } = normalise(text, kit);
  return findPhones(shadow, kit, defaults, skipSpans);
}

function kinds(text: string): FindingKind[] {
  return run(text).map((f) => f.kind);
}

function phone(text: string): boolean {
  return kinds(text).includes("phone");
}

describe("ModerationPhonesTest", function () {
  it("R1 flags a ten digit number starting 6 to 9, with or without +91, 0091, 91 or 0", function () {
    for (const text of [
      "9876543210",
      "+91 9876543210",
      "0091 9876543210",
      "91 9876543210",
      "09876543210",
      "6123456789",
    ]) {
      expect(phone(text)).toBe(true);
    }
  });
  it("R1 does not flag a ten digit number starting 5", function () {
    expect(phone("5101234567")).toBe(false);
  });
  it("R2 flags + or 00 with 8 to 15 digits and not 7 or 16", function () {
    expect(phone("+1234567")).toBe(false);
    expect(phone("+12345678")).toBe(true);
    expect(phone("+123456789012345")).toBe(true);
    expect(phone("+1234567890123456")).toBe(false);
    expect(phone("0012345678")).toBe(true);
  });
  it("R3 flags (415) 555-2671 and not (115) 555-2671", function () {
    expect(phone("(415) 555-2671")).toBe(true);
    expect(phone("(115) 555-2671")).toBe(false);
  });
  it("R4 flags 07 plus nine digits and +44 7 plus nine digits", function () {
    expect(phone("07911123456")).toBe(true);
    expect(phone("+44 7911 123456")).toBe(true);
  });
  it("R5 reports 10 to 15 other digits as phone_suspect, masked only with strictNumbers", function () {
    expect(kinds("1234567890123")).toEqual(["phone_suspect"]);
    expect(kinds("123456789012345678")).toEqual([]);
    const { shadow } = normalise("5101234567", kit);
    expect(findPhones(shadow, kit, defaults, [])[0]?.kind).toBe(
      "phone_suspect"
    );
  });
  it("a letter or digit before or after ends the run: ab9876543210 and x9876543210y are not flagged", function () {
    expect(run("ab9876543210")).toEqual([]);
    expect(run("x9876543210y")).toEqual([]);
  });
  it("the meeting id guard skips 987 654 3210 after Meeting ID but not 40 characters later", function () {
    expect(run("Meeting ID: 987 654 3210")).toEqual([]);
    expect(phone("meeting id" + " ".repeat(25) + "987 654 3210")).toBe(false);
    expect(phone("meeting id" + " ".repeat(26) + "987 654 3210")).toBe(true);
    expect(phone("meeting id" + " ".repeat(40) + "987 654 3210")).toBe(true);
  });
  it("the currency guard skips Rs 9876543210 and ₹9876543210 and $9876543210 and not paid 9876543210", function () {
    expect(run("Rs 9876543210")).toEqual([]);
    expect(run("₹9876543210")).toEqual([]);
    expect(run("$9876543210")).toEqual([]);
    expect(phone("paid 9876543210")).toBe(true);
  });
  it("fewer than ten digits without a plus is never a phone", function () {
    expect(run("order 12345678")).toEqual([]);
  });
  it("a date is cut out: 04/12/2026 9876543210 flags only the number", function () {
    const found = run("04/12/2026 9876543210");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "phone", start: 11, end: 21 });
  });
  it("a clock time never joins a run: 10:30 9876543210 flags the number only", function () {
    const found = run("10:30 9876543210");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "phone", start: 6, end: 16 });
  });
  it("a single separator noise is caught: 9 8 7 6 5 4 3 2 1 0 and 98.76.54.32.10", function () {
    expect(phone("9 8 7 6 5 4 3 2 1 0")).toBe(true);
    expect(phone("98.76.54.32.10")).toBe(true);
  });
  it("three separators in a row break the run", function () {
    expect(run("9876---543210")).toEqual([]);
  });
  it("letter O counts as zero only with six real digits: 98765O3210 flagged, O12345O678 not", function () {
    expect(phone("98765O3210")).toBe(true);
    expect(phone("O12345O678")).toBe(false);
    expect(phone("123o4567")).toBe(false);
  });
  it("spelled digits: 7 tokens no, 8 tokens with 3 words no, 8 with 4 words yes, double and triple repeat, Latin-script Hindi words count", function () {
    expect(run("one two three four five six seven")).toEqual([]);
    expect(run("9 8 7 6 5 one two three")).toEqual([]);
    expect(phone("9 8 7 6 one two three four")).toBe(true);
    expect(phone("double nine eight seven six five four three")).toBe(true);
    expect(phone("triple five two one nine eight seven")).toBe(true);
    expect(phone("nau aath saat chhe paanch char teen do ek shunya")).toBe(
      true
    );
  });
  it("one, do, sat and no alone never trigger", function () {
    expect(run("I have one or two doubts, do sat no")).toEqual([]);
  });
  it("a number inside a skipSpan (an allow-listed URL) is skipped", function () {
    const text = "join zoom.us/j/9876543210 now";
    expect(run(text)).toHaveLength(1);
    expect(run(text, [{ start: 5, end: 25 }])).toEqual([]);
  });
  it("findings are sorted and never overlap", function () {
    const found = run(
      "call 9876543210 or 9123456789 or nine eight seven six five four three two"
    );
    for (let i = 1; i < found.length; i++) {
      expect(found[i]?.start ?? 0).toBeGreaterThanOrEqual(
        found[i - 1]?.end ?? 0
      );
    }
    expect(found.length).toBeGreaterThanOrEqual(3);
  });
  it("linear time: a 20,000 character string of separators and digits returns in under 200 ms", function () {
    const text = "9 ".repeat(5000) + "1.-".repeat(3000) + "x9-".repeat(500);
    const started = Date.now();
    run(text);
    expect(Date.now() - started).toBeLessThan(200);
  });
});
