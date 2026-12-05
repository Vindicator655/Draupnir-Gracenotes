// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { settleModeration } from "../../../src/protections/moderation/ModerationHandler";
import { Value } from "@sinclair/typebox/value";
import {
  OwnLifetime,
  Protection,
} from "@the-draupnir-project/matrix-protection-suite";
import { createMock } from "ts-auto-mock";
import {
  ContactInfoRedaction,
  ContactInfoRedactionDescription,
  ContactInfoRedactionSettings,
} from "../../../src/protections/ContactInfoRedaction";
import {
  StringEventID,
  StringRoomID,
} from "@the-draupnir-project/matrix-basic-types";
import { HitLog, isoWeek } from "../../../src/protections/moderation/HitLog";
import {
  HIT_LINES_PER_MINUTE,
  NOTICES_PER_ROOM_PER_MINUTE,
} from "../../../src/protections/moderation/ModerationLimits";
import { DEFAULT_WARNING_TEXT } from "../../../src/protections/moderation/ModerationJudge";
import { messageEvent, SENDER } from "./moderation-event-fixtures";
import { makeRecorder, Recorder, SELF } from "./moderation-protection-fixtures";

function build(
  rec: Recorder,
  overrides: Record<string, unknown> = {},
  hooks?: { beforeRules?: () => void },
  now?: () => number
): ContactInfoRedaction {
  const settings = {
    ...Value.Create(ContactInfoRedactionSettings),
    ...overrides,
  };
  const protection = new ContactInfoRedaction(
    createMock<ContactInfoRedactionDescription>(),
    createMock<OwnLifetime<Protection<ContactInfoRedactionDescription>>>(),
    { eventConsequences: rec.consequences },
    rec.roomsSet,
    settings,
    {
      isNoop: () => rec.noop,
      roomMessageSender: rec.sender,
      hitLog: rec.hitLog,
      handled: rec.handled,
      log: rec.log,
      hooks,
      now,
    }
  );
  // the notices and hit lines run after the redaction: wait for them
  const handle = protection.handleEvent.bind(protection);
  protection.handleEvent = async (event) => {
    const result = await handle(event);
    await settleModeration(rec.handled);
    return result;
  };
  return protection;
}

const PHONE = { body: "call 9876543210" };
const everything = (rec: Recorder) =>
  [...rec.lines, ...rec.messages, ...rec.errors].join("\n");

describe("ContactInfoRedactionTest", function () {
  it("report mode never calls the redaction capability and writes one hit line", async function () {
    const rec = makeRecorder();
    await build(rec).handleEvent(messageEvent(PHONE));
    expect(rec.redactions).toEqual([]);
    expect(rec.messages).toEqual([]);
    expect(rec.lines).toHaveLength(1);
    expect(rec.lines[0]).toContain("(report only)");
  });
  it("default settings are mode report, emails off, strictNumbers off", function () {
    const defaults = Value.Create(ContactInfoRedactionSettings);
    expect(defaults.mode).toBe("report");
    expect(defaults.detectEmails).toBe(false);
    expect(defaults.strictNumbers).toBe(false);
    expect(defaults.warningText).toBe(DEFAULT_WARNING_TEXT);
  });
  it("an invalid mode value is rejected by the settings schema", function () {
    const defaults = Value.Create(ContactInfoRedactionSettings);
    expect(Value.Check(ContactInfoRedactionSettings, defaults)).toBe(true);
    expect(
      Value.Check(ContactInfoRedactionSettings, { ...defaults, mode: "ban" })
    ).toBe(false);
  });
  it("global noop true overrides mode redact: no redaction, a report line", async function () {
    const rec = makeRecorder();
    rec.noop = true;
    await build(rec, { mode: "redact" }).handleEvent(messageEvent(PHONE));
    expect(rec.redactions).toEqual([]);
    expect(rec.lines[0]).toContain("(report only)");
  });
  it("redact mode redacts the event with the plain-words reason and sends the warning once", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact" }).handleEvent(messageEvent(PHONE));
    expect(rec.redactions).toHaveLength(1);
    expect(rec.redactions[0]?.eventID).toBe("$event1");
    expect(rec.redactions[0]?.reason).not.toMatch(/\d/);
    expect(rec.messages).toEqual([DEFAULT_WARNING_TEXT]);
    expect(rec.lines[0]).toContain("(removed)");
  });
  it("redact_and_repost posts the cleaned text as the bot and names the sender by the account name (a display name is never read)", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact_and_repost" }).handleEvent(
      messageEvent(PHONE)
    );
    expect(rec.messages).toEqual([
      DEFAULT_WARNING_TEXT,
      "teacher wrote: call [contact details removed]",
    ]);
  });
  it("an account name holding a phone number or a link is masked in the repost", async function () {
    const cases: [string, string][] = [
      [
        "@9876543210:example.org",
        "[contact details removed] wrote: call [contact details removed]",
      ],
      [
        "@evil.xyz:example.org",
        "[link removed] wrote: call [contact details removed]",
      ],
    ];
    for (const [sender, expected] of cases) {
      const rec = makeRecorder();
      await build(rec, { mode: "redact_and_repost" }).handleEvent(
        messageEvent(PHONE, { sender })
      );
      expect(rec.messages[1]).toBe(expected);
    }
  });
  it("every notice and repost carries an empty m.mentions so no ping rule applies", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact_and_repost" }).handleEvent(
      messageEvent(PHONE)
    );
    expect(rec.contents).toHaveLength(2);
    for (const content of rec.contents) {
      expect(content["m.mentions"]).toEqual({});
    }
  });
  it("a Matrix id in the reposted text is broken so it cannot ping", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact_and_repost" }).handleEvent(
      messageEvent({ body: "hello @user:example.org call 9876543210" })
    );
    const repost = rec.messages[1] ?? "";
    expect(repost).toContain("wrote:");
    expect(repost).not.toContain("@user:example.org");
    expect(repost.replace(/\u200b/g, "")).toContain("@user:example.org");
  });
  it("@room in the reposted text never reaches the room as a ping", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact_and_repost" }).handleEvent(
      messageEvent({ body: "attention @room call 9876543210" })
    );
    expect(rec.messages.join("\n")).not.toContain("@room");
    for (const content of rec.contents) {
      expect(content["m.mentions"]).toEqual({});
    }
  });
  it("the final repost string is judged: if anything is still found the repost is skipped and one counts-only line is logged", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact_and_repost" }).handleEvent(
      messageEvent({ body: "thanks @teacher7 call 9876543210" })
    );
    expect(rec.redactions).toHaveLength(1);
    expect(rec.messages).toEqual([DEFAULT_WARNING_TEXT]);
    expect(rec.errors).toHaveLength(1);
    expect(everything(rec)).not.toMatch(/teacher7|9876543210/);
  });
  it("no loop: the bot's own repost is ignored when seen again, and the repost text holds no finding", async function () {
    const rec = makeRecorder();
    const protection = build(rec, { mode: "redact_and_repost" });
    await protection.handleEvent(messageEvent(PHONE));
    const repost = rec.messages[1] ?? "";
    expect(repost).not.toBe("");
    const before = rec.lines.length;
    await protection.handleEvent(
      messageEvent({ body: repost }, { sender: SELF, eventID: "$sent" })
    );
    expect(rec.lines).toHaveLength(before);
    // and a member posting the same text is clean too
    await protection.handleEvent(
      messageEvent({ body: repost }, { eventID: "$copy" })
    );
    expect(rec.lines).toHaveLength(before);
  });
  it("the bot's own event is ignored", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact" }).handleEvent(
      messageEvent(PHONE, { sender: SELF })
    );
    expect(rec.lines).toEqual([]);
    expect(rec.redactions).toEqual([]);
  });
  it("an exempt user is ignored", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact", exemptUsers: [SENDER] }).handleEvent(
      messageEvent(PHONE)
    );
    expect(rec.lines).toEqual([]);
  });
  it("a clean message does nothing", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact" }).handleEvent(
      messageEvent({ body: "see you at ten" })
    );
    expect(rec.lines).toEqual([]);
    expect(rec.redactions).toEqual([]);
  });
  it("an edit whose m.new_content has a number is judged and the edit event is redacted, not the original", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact" }).handleEvent(
      messageEvent(
        {
          body: "* see edit",
          "m.new_content": { body: "call 9876543210" },
          "m.relates_to": { rel_type: "m.replace", event_id: "$original" },
        },
        { eventID: "$edit1" }
      )
    );
    expect(rec.redactions.map((r) => r.eventID)).toEqual(["$edit1"]);
  });
  it("a caption with a number is judged, a clean filename is not", async function () {
    const rec = makeRecorder();
    const protection = build(rec, { mode: "redact" });
    await protection.handleEvent(
      messageEvent({
        msgtype: "m.image",
        body: "ring 9876543210",
        filename: "photo.jpg",
        file: { url: "mxc://x/y" },
      })
    );
    expect(rec.redactions).toHaveLength(1);
    const clean = makeRecorder();
    await build(clean, { mode: "redact" }).handleEvent(
      messageEvent({
        msgtype: "m.image",
        body: "photo.jpg",
        filename: "photo.jpg",
        file: { url: "mxc://x/y" },
      })
    );
    expect(clean.redactions).toEqual([]);
    expect(clean.lines).toEqual([]);
  });
  it("an event with both a phone and an unknown link is reported by this protection for the phone only", async function () {
    const rec = makeRecorder();
    await build(rec).handleEvent(
      messageEvent({ body: "call 9876543210 https://example.org/x" })
    );
    expect(rec.lines).toHaveLength(1);
    expect(rec.lines[0]).toContain("phone number");
    expect(rec.lines[0]).not.toContain("a link");
  });
  it("a handle_suspect is counted and never redacted even in redact mode", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact" }).handleEvent(
      messageEvent({ body: "thanks @teacher7 bye" })
    );
    expect(rec.lines).toHaveLength(1);
    expect(rec.lines[0]).toContain("(report only)");
    expect(rec.redactions).toEqual([]);
  });
  it("a detector failure lets the message through and logs one counts-only error line", async function () {
    const rec = makeRecorder();
    await build(
      rec,
      { mode: "redact" },
      {
        beforeRules: () => {
          throw new Error("boom 9876543210");
        },
      }
    ).handleEvent(messageEvent(PHONE));
    expect(rec.redactions).toEqual([]);
    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0]).not.toMatch(/9876543210|boom/);
  });
  it("the warning text contains no digits and no links", function () {
    expect(DEFAULT_WARNING_TEXT).not.toMatch(/\d|https?:|www\./);
  });
  it("redaction failure is logged once and the protection keeps running", async function () {
    const rec = makeRecorder();
    rec.failRedaction = true;
    const protection = build(rec, { mode: "redact" });
    const failed = await protection.handleEvent(messageEvent(PHONE));
    expect(failed.isOkay).toBe(false);
    expect(rec.errors).toHaveLength(1);
    rec.failRedaction = false;
    await protection.handleEvent(messageEvent(PHONE, { eventID: "$event2" }));
    expect(rec.redactions.map((r) => r.eventID)).toEqual(["$event2"]);
  });
  it("no log call receives the message body", async function () {
    const rec = makeRecorder();
    rec.failRedaction = true;
    await build(rec, { mode: "redact_and_repost" }).handleEvent(
      messageEvent({ body: "call 9876543210" })
    );
    const out = everything(rec);
    for (const secret of ["9876543210", "call ", SENDER, "teacher"]) {
      expect(out).not.toContain(secret);
    }
  });
  it("M1: the redaction does not wait for the management-room write", async function () {
    const rec = makeRecorder();
    rec.hitLog = new HitLog(
      () => new Promise<void>(() => undefined),
      null,
      () => new Date()
    );
    void build(rec, { mode: "redact" }).handleEvent(messageEvent(PHONE));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(rec.redactions).toHaveLength(1);
  });
  it("M1: a failing management-room write does not undo or block the redaction", async function () {
    const rec = makeRecorder();
    rec.hitLog = new HitLog(
      async () => {
        throw new Error("429");
      },
      null,
      () => new Date()
    );
    const result = await build(rec, { mode: "redact" }).handleEvent(
      messageEvent(PHONE)
    );
    expect(result.isOkay).toBe(true);
    expect(rec.redactions).toHaveLength(1);
  });
  it("M2: a failed redaction is reported as not removed, counted apart, and can be retried", async function () {
    const rec = makeRecorder();
    rec.failRedaction = true;
    const protection = build(rec, { mode: "redact" });
    await protection.handleEvent(messageEvent(PHONE));
    expect(rec.lines).toHaveLength(1);
    expect(rec.lines[0]).toContain("could not be removed");
    expect(rec.lines[0]).not.toContain("(removed)");
    const week = rec.hitLog.week(isoWeek(new Date()));
    expect(week?.removedBy).toEqual({});
    expect(week?.failed).toBe(1);
    rec.failRedaction = false;
    await protection.handleEvent(messageEvent(PHONE));
    expect(rec.redactions).toHaveLength(1);
    expect(rec.hitLog.week(isoWeek(new Date()))?.removedBy).toEqual({
      ContactInfoRedaction: 1,
    });
  });
  it("M3: at most 3 notices per room per minute; every message is still removed", async function () {
    const rec = makeRecorder();
    let now = 1_000_000;
    const protection = build(
      rec,
      { mode: "redact", warningText: "please do not share contact details" },
      undefined,
      () => now
    );
    for (let k = 0; k < 10; k++) {
      await protection.handleEvent(messageEvent(PHONE, { eventID: `$e${k}` }));
    }
    expect(rec.redactions).toHaveLength(10);
    expect(rec.messages).toHaveLength(NOTICES_PER_ROOM_PER_MINUTE);
    now += 61_000;
    await protection.handleEvent(messageEvent(PHONE, { eventID: "$later" }));
    expect(rec.messages).toHaveLength(NOTICES_PER_ROOM_PER_MINUTE + 1);
  });
  it("M3: hit lines past the limit are folded into one count line", async function () {
    const lines: string[] = [];
    let t = new Date("2026-12-09T10:00:00Z");
    const log = new HitLog(
      async (l) => void lines.push(l),
      null,
      () => t
    );
    for (let k = 0; k < HIT_LINES_PER_MINUTE + 5; k++) {
      await log.record({
        roomID: "!r:x" as StringRoomID,
        eventID: `$e${k}` as StringEventID,
        kinds: ["phone"],
        protection: "ContactInfoRedaction",
        mode: "report",
      });
    }
    expect(lines).toHaveLength(HIT_LINES_PER_MINUTE);
    expect(log.week(isoWeek(t))?.events).toBe(HIT_LINES_PER_MINUTE + 5);
    t = new Date(t.getTime() + 61_000);
    await log.record({
      roomID: "!r:x" as StringRoomID,
      eventID: "$z" as StringEventID,
      kinds: ["phone"],
      protection: "ContactInfoRedaction",
      mode: "report",
    });
    expect(lines).toHaveLength(HIT_LINES_PER_MINUTE + 2);
    expect(lines[HIT_LINES_PER_MINUTE]).toContain("5 more");
  });
});
