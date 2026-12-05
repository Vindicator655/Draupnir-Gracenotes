// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { judgeEvent } from "../../../src/protections/moderation/ModerationJudge";
import { DEFAULT_WARNING_TEXT } from "../../../src/protections/moderation/ModerationJudge";
import {
  DEFAULT_DETECT_SETTINGS,
  detect,
} from "../../../src/protections/moderation-kit";
import { buildExtracted } from "../../../src/protections/moderation-kit/extract";
import { messageEvent, SENDER } from "./moderation-event-fixtures";

const SELF = "@bot:example.org";
const ctx = (scope: "contact" | "links", over = {}) => ({
  selfUserID: SELF,
  exemptUsers: [] as string[],
  settings: DEFAULT_DETECT_SETTINGS,
  feeds: null,
  scope,
  ...over,
});

describe("ModerationJudgeTest", function () {
  it("null for the bot's own event", function () {
    const event = messageEvent({ body: "call 9876543210" }, { sender: SELF });
    expect(judgeEvent(event, ctx("contact"))).toBe(null);
  });
  it("null for an exempt user", function () {
    const event = messageEvent({ body: "call 9876543210" });
    expect(judgeEvent(event, ctx("contact", { exemptUsers: [SENDER] }))).toBe(
      null
    );
  });
  it("null for a reaction, a state event and an encrypted event", function () {
    for (const type of ["m.reaction", "m.room.topic", "m.room.encrypted"]) {
      expect(
        judgeEvent(
          messageEvent({ body: "call 9876543210" }, { type }),
          ctx("contact")
        )
      ).toBe(null);
    }
  });
  it("contact scope reports a phone and a social link and not an unknown link", function () {
    const event = messageEvent({
      body: "call 9876543210 or wa.me/919876543210 or https://example.org/x",
    });
    const judgement = judgeEvent(event, ctx("contact"));
    expect(judgement?.kinds).toEqual(["phone", "social_link"]);
  });
  it("links scope reports an unknown link and a shortener and not a phone", function () {
    const event = messageEvent({
      body: "call 9876543210 https://example.org/x https://bit.ly/abc",
    });
    expect(judgeEvent(event, ctx("links"))?.kinds).toEqual([
      "unknown_link",
      "shortener",
    ]);
  });
  it("edited is true when only m.new_content holds the number", function () {
    const event = messageEvent({
      body: "* see edit",
      "m.new_content": { body: "call 9876543210" },
    });
    expect(judgeEvent(event, ctx("contact"))?.edited).toBe(true);
    expect(
      judgeEvent(messageEvent({ body: "call 9876543210" }), ctx("contact"))
        ?.edited
    ).toBe(false);
  });
  it("a clean message gives null", function () {
    expect(
      judgeEvent(messageEvent({ body: "see you at ten" }), ctx("contact"))
    ).toBe(null);
  });
  it("a detector failure gives null (fail open) and does not throw", function () {
    let failures = 0;
    const event = messageEvent({ body: "call 9876543210" });
    const judgement = judgeEvent(
      event,
      ctx("contact", {
        onFailure: () => failures++,
        hooks: {
          beforeRules: () => {
            throw new Error("boom");
          },
        },
      })
    );
    expect(judgement).toBe(null);
    expect(failures).toBe(1);
  });
  it("the warning text does not itself trigger a finding", function () {
    const result = detect(
      buildExtracted({ body: DEFAULT_WARNING_TEXT }),
      DEFAULT_DETECT_SETTINGS
    );
    expect(result.findings).toEqual([]);
    expect(DEFAULT_WARNING_TEXT).not.toMatch(/\d/);
  });
  it("the judgement carries kinds and masked text only, no sender", function () {
    const event = messageEvent({ body: "call 9876543210" });
    const judgement = judgeEvent(event, ctx("contact"));
    expect(Object.keys(judgement ?? {}).sort()).toEqual([
      "edited",
      "fields",
      "kinds",
      "masked",
    ]);
    expect(JSON.stringify(judgement)).not.toContain(SENDER);
  });
});
