// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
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
  LinkScanProtection,
  LinkScanProtectionDescription,
  LinkScanProtectionSettings,
} from "../../../src/protections/LinkScanProtection";
import { settleModeration } from "../../../src/protections/moderation/ModerationHandler";
import { kit as builtIn } from "../../../src/protections/moderation-kit";
import { Kit } from "../../../src/protections/moderation-kit/types";
import {
  DraupnirMode,
  buildLive,
} from "../../../src/protections/chat-safety/overrides";
import { messageEvent } from "./moderation-event-fixtures";
import { makeRecorder, Recorder } from "./moderation-protection-fixtures";
import { loadVectors } from "./moderation-kit-fixtures";

type View = { mode: () => DraupnirMode; kit: () => Kit };
const view = (mode: DraupnirMode, kit: Kit = builtIn): View => ({
  mode: () => mode,
  kit: () => kit,
});

function contact(
  rec: Recorder,
  overrides: Record<string, unknown>,
  chatSafety?: View
): ContactInfoRedaction {
  const p = new ContactInfoRedaction(
    createMock<ContactInfoRedactionDescription>(),
    createMock<OwnLifetime<Protection<ContactInfoRedactionDescription>>>(),
    { eventConsequences: rec.consequences },
    rec.roomsSet,
    { ...Value.Create(ContactInfoRedactionSettings), ...overrides },
    {
      isNoop: () => rec.noop,
      roomMessageSender: rec.sender,
      hitLog: rec.hitLog,
      handled: rec.handled,
      log: rec.log,
      chatSafety,
    }
  );
  const handle = p.handleEvent.bind(p);
  p.handleEvent = async (e) => {
    const r = await handle(e);
    await settleModeration(rec.handled);
    return r;
  };
  return p;
}

function links(
  rec: Recorder,
  overrides: Record<string, unknown>,
  chatSafety?: View
): LinkScanProtection {
  const p = new LinkScanProtection(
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
      chatSafety,
    }
  );
  const handle = p.handleEvent.bind(p);
  p.handleEvent = async (e) => {
    const r = await handle(e);
    await settleModeration(rec.handled);
    return r;
  };
  return p;
}

const PHONE = { body: "call 9876543210" };
const published = (entries: [string, string][]): Kit => {
  const live = buildLive(builtIn, loadVectors(), {
    version: 2,
    kitVersion: "x",
    modes: { draupnir: "redact", filter: "report" },
    wording: {},
    entries: entries.map(([kind, value]) => ({ kind, value })),
  });
  if (live === null) {
    throw new Error("fixture ruleset rejected");
  }
  return live.kit;
};

describe("ChatSafetyHandlerTest", function () {
  it("without the client (URL or secret blank) the protections behave as before", async function () {
    const rec = makeRecorder();
    await contact(rec, { mode: "redact" }).handleEvent(messageEvent(PHONE));
    expect(rec.redactions).toHaveLength(1);
  });

  it("effective mode off: nothing is judged, counted or removed", async function () {
    const rec = makeRecorder();
    await contact(rec, { mode: "redact" }, view("off")).handleEvent(
      messageEvent(PHONE)
    );
    expect(rec.redactions).toEqual([]);
    expect(rec.lines).toEqual([]);
    expect(rec.messages).toEqual([]);
  });

  it("effective mode report: counts only, even when the protection is set to redact", async function () {
    const rec = makeRecorder();
    await contact(rec, { mode: "redact" }, view("report")).handleEvent(
      messageEvent(PHONE)
    );
    expect(rec.redactions).toEqual([]);
    expect(rec.lines).toHaveLength(1);
    expect(rec.lines[0]).toContain("(report only)");
  });

  it("effective mode redact removes only when the protection is itself set to redact", async function () {
    const a = makeRecorder();
    await contact(a, { mode: "redact" }, view("redact")).handleEvent(
      messageEvent(PHONE)
    );
    expect(a.redactions).toHaveLength(1);
    const b = makeRecorder();
    await contact(b, { mode: "report" }, view("redact")).handleEvent(
      messageEvent(PHONE)
    );
    expect(b.redactions).toEqual([]);
  });

  it("the global no-op flag still wins", async function () {
    const rec = makeRecorder();
    rec.noop = true;
    await contact(rec, { mode: "redact" }, view("redact")).handleEvent(
      messageEvent(PHONE)
    );
    expect(rec.redactions).toEqual([]);
  });

  it("a published blocked host is judged by the link protection; the kit is read per event", async function () {
    const body = { body: "see https://ok.example/a" };
    const before = makeRecorder();
    await links(before, { mode: "report" }, view("report")).handleEvent(
      messageEvent(body)
    );
    expect(before.lines).toHaveLength(1); // not on the school's list: reported
    const allowed = makeRecorder();
    await links(
      allowed,
      { mode: "report" },
      view("report", published([["allowed_host", "ok.example"]]))
    ).handleEvent(messageEvent(body));
    expect(allowed.lines).toEqual([]);
  });

  it("a published handle trigger is found by the contact protection", async function () {
    const rec = makeRecorder();
    await contact(
      rec,
      { mode: "redact" },
      view("redact", published([["blocked_handle_trigger", "hit me up"]]))
    ).handleEvent(messageEvent({ body: "hit me up rajesh99 ok" }));
    expect(rec.redactions).toHaveLength(1);
    const plain = makeRecorder();
    await contact(plain, { mode: "redact" }, view("redact")).handleEvent(
      messageEvent({ body: "hit me up rajesh99 ok" })
    );
    expect(plain.redactions).toEqual([]);
  });

  it("a published placeholder is used in the repost unless the operator set their own", async function () {
    const kit = published([["contact_placeholder", "[phone gone]"]]);
    const a = makeRecorder();
    await contact(
      a,
      { mode: "redact_and_repost" },
      view("redact", kit)
    ).handleEvent(messageEvent(PHONE));
    expect(a.messages[1]).toBe("teacher wrote: call [phone gone]");
    const b = makeRecorder();
    await contact(
      b,
      { mode: "redact_and_repost", contactPlaceholder: "[mine]" },
      view("redact", kit)
    ).handleEvent(messageEvent(PHONE));
    expect(b.messages[1]).toBe("teacher wrote: call [mine]");
  });
});
