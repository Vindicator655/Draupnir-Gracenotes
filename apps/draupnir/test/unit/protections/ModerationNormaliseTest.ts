// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { normalise } from "../../../src/protections/moderation-kit/normalise";
import { kit } from "../../../src/protections/moderation-kit/kit";
import { loadVectors } from "./moderation-kit-fixtures";

describe("ModerationNormaliseTest", function () {
  it("ASCII text is unchanged and the map is the identity", function () {
    const { shadow, map } = normalise("abc 123", kit);
    expect(shadow).toBe("abc 123");
    expect(map).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
  it("fullwidth digits fold to ASCII and map back one to one", function () {
    const { shadow, map } = normalise("９８７６", kit);
    expect(shadow).toBe("9876");
    expect(map).toEqual([0, 1, 2, 3, 4]);
  });
  it("Devanagari, Arabic-Indic, Bengali and Malayalam digits fold", function () {
    expect(normalise("९", kit).shadow).toBe("9");
    expect(normalise("٩", kit).shadow).toBe("9");
    expect(normalise("৯", kit).shadow).toBe("9");
    expect(normalise("൯", kit).shadow).toBe("9");
  });
  it("zero-width characters are deleted and the map skips them", function () {
    const { shadow, map } = normalise("9​8", kit);
    expect(shadow).toBe("98");
    expect(map).toEqual([0, 2, 3]);
  });
  it("a soft hyphen is deleted", function () {
    expect(normalise("a­b", kit).shadow).toBe("ab");
  });
  it("a ligature expands and both output units map to the same original index", function () {
    const { shadow, map } = normalise("ﬁx", kit);
    expect(shadow).toBe("fix");
    expect(map).toEqual([0, 0, 1, 2]);
  });
  it("a surrogate pair counts as one code point", function () {
    const { shadow, map } = normalise("😀9", kit);
    expect(shadow).toBe("😀9");
    expect(map).toHaveLength(3);
    expect(map).toEqual([0, 1, 2]);
  });
  it("lowercase is applied", function () {
    expect(normalise("INSTA", kit).shadow).toBe("insta");
  });
  it("a combining mark after a letter is kept (offsets stay code points)", function () {
    const { shadow, map } = normalise("éx", kit);
    expect(Array.from(shadow)).toHaveLength(3);
    expect(map).toEqual([0, 1, 2, 3]);
  });
  it("an empty string gives an empty shadow and map [0]", function () {
    expect(normalise("", kit)).toEqual({ shadow: "", map: [0] });
  });
  it("the map is non-decreasing and ends at the original length", function () {
    for (const testCase of loadVectors().text_cases) {
      for (const text of Object.values(testCase.input)) {
        const { shadow, map } = normalise(text, kit);
        expect(map).toHaveLength(Array.from(shadow).length + 1);
        expect(map[map.length - 1]).toBe(Array.from(text).length);
        for (let i = 1; i < map.length; i++) {
          expect(map[i] ?? -1).toBeGreaterThanOrEqual(map[i - 1] ?? 0);
        }
      }
    }
  });
  it("the identity map holds for every plain ASCII vector body", function () {
    for (const testCase of loadVectors().text_cases) {
      const body = testCase.input.body ?? "";
      if (!/^[\x20-\x7e]*$/.test(body) || /[A-Z]/.test(body)) {
        continue;
      }
      const { shadow, map } = normalise(body, kit);
      expect(shadow).toBe(body);
      expect(map).toEqual(Array.from({ length: body.length + 1 }, (_, i) => i));
    }
  });
});
