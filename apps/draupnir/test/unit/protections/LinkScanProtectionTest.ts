// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import expect from "expect";
import { settleModeration } from "../../../src/protections/moderation/ModerationHandler";
import { Value } from "@sinclair/typebox/value";
import {
  OwnLifetime,
  Protection,
} from "@the-draupnir-project/matrix-protection-suite";
import { createMock } from "ts-auto-mock";
import {
  LinkScanProtection,
  LinkScanProtectionDescription,
  LinkScanProtectionSettings,
} from "../../../src/protections/LinkScanProtection";
import { DEFAULT_WARNING_TEXT } from "../../../src/protections/moderation/ModerationJudge";
import { FeedLookup } from "../../../src/protections/moderation-kit";
import { messageEvent, SENDER } from "./moderation-event-fixtures";
import { makeRecorder, Recorder, SELF } from "./moderation-protection-fixtures";

function build(
  rec: Recorder,
  overrides: Record<string, unknown> = {},
  hooks?: { beforeRules?: () => void },
  openFeed?: (file: string) => FeedLookup & { refresh(): void }
): LinkScanProtection {
  const protection = new LinkScanProtection(
    createMock<LinkScanProtectionDescription>(),
    createMock<OwnLifetime<Protection<LinkScanProtectionDescription>>>(),
    { eventConsequences: rec.consequences },
    rec.roomsSet,
    { ...Value.Create(LinkScanProtectionSettings), ...overrides },
    {
      isNoop: () => rec.noop,
      roomMessageSender: rec.sender,
      hitLog: rec.hitLog,
      handled: rec.handled,
      log: rec.log,
      hooks,
      openFeed,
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

const LINK = { body: "read https://example.org/page ok" };
const errorsOf = (rec: Recorder) =>
  rec.errors.filter((e) => !/not in use/.test(e));
const everything = (rec: Recorder) =>
  [...rec.lines, ...rec.messages, ...rec.errors].join("\n");

describe("LinkScanProtectionTest", function () {
  it("link: report mode never calls the redaction capability and writes one hit line", async function () {
    const rec = makeRecorder();
    await build(rec).handleEvent(messageEvent(LINK));
    expect(rec.redactions).toEqual([]);
    expect(rec.lines).toHaveLength(1);
    expect(rec.lines[0]).toContain("(report only)");
  });
  it("link: global noop true overrides mode redact", async function () {
    const rec = makeRecorder();
    rec.noop = true;
    await build(rec, { mode: "redact" }).handleEvent(messageEvent(LINK));
    expect(rec.redactions).toEqual([]);
  });
  it("link: redact mode redacts and sends the warning once", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact" }).handleEvent(messageEvent(LINK));
    expect(rec.redactions).toHaveLength(1);
    expect(rec.messages).toEqual([DEFAULT_WARNING_TEXT]);
  });
  it("link: the bot's own event and an exempt user are ignored", async function () {
    const rec = makeRecorder();
    const protection = build(rec, { mode: "redact", exemptUsers: [SENDER] });
    await protection.handleEvent(messageEvent(LINK));
    await protection.handleEvent(messageEvent(LINK, { sender: SELF }));
    expect(rec.lines).toEqual([]);
  });
  it("link: an edit with a link in m.new_content redacts the edit event", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact" }).handleEvent(
      messageEvent(
        {
          body: "* ok",
          "m.new_content": { body: "see https://example.org/x" },
        },
        { eventID: "$edit" }
      )
    );
    expect(rec.redactions.map((r) => r.eventID)).toEqual(["$edit"]);
  });
  it("link: a caption with a link is judged", async function () {
    const rec = makeRecorder();
    await build(rec).handleEvent(
      messageEvent({
        msgtype: "m.image",
        body: "see https://example.org/x",
        filename: "a.jpg",
        file: { url: "mxc://x/y" },
      })
    );
    expect(rec.lines).toHaveLength(1);
  });
  it("link: a detector failure lets the message through and logs one counts-only error line", async function () {
    const rec = makeRecorder();
    await build(
      rec,
      { mode: "redact" },
      {
        beforeRules: () => {
          throw new Error("boom https://example.org/x");
        },
      }
    ).handleEvent(messageEvent(LINK));
    expect(rec.redactions).toEqual([]);
    expect(errorsOf(rec)).toHaveLength(1);
    expect(rec.errors.join(" ")).not.toMatch(/boom|example\.org\/x/);
  });
  it("link: redaction failure is logged once and the protection keeps running", async function () {
    const rec = makeRecorder();
    rec.failRedaction = true;
    const protection = build(rec, { mode: "redact" });
    await protection.handleEvent(messageEvent(LINK));
    expect(errorsOf(rec)).toHaveLength(1);
    rec.failRedaction = false;
    await protection.handleEvent(messageEvent(LINK, { eventID: "$e2" }));
    expect(rec.redactions).toHaveLength(1);
  });
  it("link: no log call receives the message body", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact" }).handleEvent(messageEvent(LINK));
    for (const secret of ["example.org/page", "read ", SENDER, "teacher"]) {
      expect(everything(rec)).not.toContain(secret);
    }
  });
  it("an allow-listed Zoom link and a YouTube watch link pass untouched", async function () {
    const rec = makeRecorder();
    await build(rec, { mode: "redact" }).handleEvent(
      messageEvent({
        body: "https://zoom.us/j/123 and https://www.youtube.com/watch?v=abc",
      })
    );
    expect(rec.lines).toEqual([]);
  });
  it("a matrix.to link is not allowed (it stays off the allow-list)", async function () {
    const rec = makeRecorder();
    await build(rec).handleEvent(
      messageEvent({ body: "https://matrix.to/#/@a:example.org" })
    );
    expect(rec.lines).toHaveLength(1);
  });
  it("a hidden href is reported with kind unknown_link and the message body is not required to contain a URL", async function () {
    const rec = makeRecorder();
    await build(rec).handleEvent(
      messageEvent({
        body: "click here",
        format: "org.matrix.custom.html",
        formatted_body: '<a href="https://evil.example/x">click here</a>',
      })
    );
    expect(rec.lines[0]).toContain("link");
  });
  it("a mismatch anchor is reported as mismatch", async function () {
    const rec = makeRecorder();
    await build(rec).handleEvent(
      messageEvent({
        body: "x",
        format: "org.matrix.custom.html",
        formatted_body:
          '<a href="https://evil.example/x">https://zoom.us/j/123</a>',
      })
    );
    expect(rec.lines[0]).toContain("link that hides where it goes");
  });
  it("a shortener is reported even under blocklist_only", async function () {
    const rec = makeRecorder();
    await build(rec, { policy: "blocklist_only" }).handleEvent(
      messageEvent({ body: "https://bit.ly/abc" })
    );
    expect(rec.lines[0]).toContain("shortened link");
    const quiet = makeRecorder();
    await build(quiet, { policy: "blocklist_only" }).handleEvent(
      messageEvent(LINK)
    );
    expect(quiet.lines).toEqual([]);
  });
  it("default feedsEnabled is false and no file is read", async function () {
    const rec = makeRecorder();
    let opened = 0;
    const protection = build(
      rec,
      { feedFilePath: "/some/feed.txt" },
      undefined,
      () => {
        opened++;
        throw new Error("must not open");
      }
    );
    await protection.handleEvent(messageEvent(LINK));
    await protection.handleEvent(messageEvent(LINK, { eventID: "$2" }));
    expect(Value.Create(LinkScanProtectionSettings).feedsEnabled).toBe(false);
    expect(opened).toBe(0);
    expect(rec.errors.filter((e) => /not in use/.test(e))).toHaveLength(1);
  });
  it("with feedsEnabled true and a fixture file, a listed host is block_feed even on an allowed host", async function () {
    const file = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "feedp-")),
      "feed.txt"
    );
    fs.writeFileSync(file, "zoom.us\n");
    const rec = makeRecorder();
    await build(rec, { feedsEnabled: true, feedFilePath: file }).handleEvent(
      messageEvent({ body: "https://zoom.us/j/1" })
    );
    expect(rec.lines).toHaveLength(1);
    expect(rec.lines[0]).toContain("block list");
  });
  it("a stale feed file is ignored and one line is logged", async function () {
    const file = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "feeds-")),
      "feed.txt"
    );
    fs.writeFileSync(file, "zoom.us\n");
    const old = new Date(Date.now() - 100 * 3600_000);
    fs.utimesSync(file, old, old);
    const rec = makeRecorder();
    const protection = build(rec, { feedsEnabled: true, feedFilePath: file });
    await protection.handleEvent(messageEvent({ body: "https://zoom.us/j/1" }));
    await protection.handleEvent(
      messageEvent({ body: "https://zoom.us/j/1" }, { eventID: "$2" })
    );
    expect(rec.lines).toEqual([]);
    expect(rec.errors.filter((e) => /out of date/.test(e))).toHaveLength(1);
  });
  it("a social link is not reported by this protection (ContactInfoRedaction owns it)", async function () {
    const rec = makeRecorder();
    await build(rec).handleEvent(
      messageEvent({ body: "see instagram.com/amy_88" })
    );
    expect(rec.lines).toEqual([]);
  });
  it("the settings schema defaults: mode report, policy allowlist, feedsEnabled false", function () {
    const d = Value.Create(LinkScanProtectionSettings);
    expect(d.mode).toBe("report");
    expect(d.policy).toBe("allowlist");
    expect(d.feedsEnabled).toBe(false);
    expect(d.feedMaxAgeHours).toBe(48);
    expect(d.blockShorteners).toBe(true);
  });
});
