// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { findHandles } from "../../../src/protections/moderation-kit/handles";
import { normalise } from "../../../src/protections/moderation-kit/normalise";
import { kit } from "../../../src/protections/moderation-kit/kit";

function run(text: string, detectEmails = false) {
  return findHandles(normalise(text, kit).shadow, kit, { detectEmails }).map(
    (f) => [f.kind, f.start, f.end]
  );
}

describe("ModerationHandlesTest", function () {
  it('H2 flags @cool_teacher99 after "insta"', function () {
    expect(run("follow me on insta @cool_teacher99")).toEqual([
      ["handle", 19, 34],
    ]);
  });
  it("H2 needs the trigger within 40 characters: 40 yes, 41 no", function () {
    expect(run("dm me" + " ".repeat(35) + "@amy")).toEqual([
      ["handle", 40, 44],
    ]);
    expect(run("dm me" + " ".repeat(36) + "@amy")).toEqual([
      ["handle_suspect", 41, 45],
    ]);
  });
  it('H3 flags the dotted token after "dm me:"', function () {
    expect(run("dm me: cool.teacher")).toEqual([["handle", 7, 19]]);
  });
  it('H3 flags amy_88 after "my snap is"', function () {
    expect(run("my snap is amy_88")).toEqual([["handle", 11, 17]]);
  });
  it('H3 flags a plain word after an explicit platform word: "ig: amy"', function () {
    expect(run("ig: amy")).toEqual([["handle", 4, 7]]);
  });
  it('H3 does not flag a plain word after a non-platform trigger: "add me tomorrow"', function () {
    expect(run("add me tomorrow")).toEqual([]);
    expect(run("add me tomorrow.")).toEqual([]);
  });
  it("a Matrix mention is never flagged: @user:gracenotes-music.com, @gn_abc123, and a mention at the start of a line", function () {
    expect(run("@user:gracenotes-music.com please join")).toEqual([]);
    expect(run("@gn_abc123 hello")).toEqual([]);
    expect(run("insta\n@user:gracenotes-music.com")).toEqual([]);
    expect(run("dm me @gn_abc123")).toEqual([]);
  });
  it("an email is flagged only with detectEmails", function () {
    expect(run("email a@b.com")).toEqual([]);
    expect(run("email a@b.com", true)).toEqual([["handle", 6, 13]]);
  });
  it("a@b.com is not read as a handle (the @ is preceded by a name character)", function () {
    expect(run("mail amy@school.com")).toEqual([]);
  });
  it("H4 counts @teacher7 as handle_suspect and does not mask it", function () {
    expect(run("thanks @teacher7 bye")).toEqual([["handle_suspect", 7, 16]]);
  });
  it("a trigger on the previous line does not reach this line (choice 7)", function () {
    expect(run("dm me\n@amy_k")).toEqual([["handle_suspect", 6, 12]]);
  });
  it("case-insensitive: INSTA @Amy_9", function () {
    expect(run("INSTA @Amy_9")).toEqual([["handle", 6, 12]]);
  });
  it("a handle inside a URL path is left to links.ts: instagram.com/amy_88 produces no handle finding", function () {
    expect(run("see instagram.com/amy_88 now")).toEqual([]);
  });
});
