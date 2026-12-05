// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { StringEventID } from "@the-draupnir-project/matrix-basic-types";
import { HitLog } from "../../../src/protections/moderation/HitLog";
import {
  WeeklySummary,
  nextFireTime,
  summaryText,
} from "../../../src/protections/moderation/WeeklySummary";
import { ROOM_ID } from "./moderation-event-fixtures";

const WEEK = {
  events: 5,
  rooms: ["!a:x", "!b:x"],
  kinds: {
    phone: 3,
    handle: 1,
    social_link: 1,
    unknown_link: 1,
    shortener: 1,
    phone_suspect: 1,
  },
  removedBy: {},
};

type Timer = { fn: () => void; ms: number; cleared: boolean };

function harness(start = "2026-12-14T04:00:00Z", failPost = false) {
  let now = new Date(start);
  const timers: Timer[] = [];
  const posts: string[] = [];
  const errors: string[] = [];
  const hitLog = new HitLog(
    async () => undefined,
    null,
    () => new Date("2026-12-09T10:00:00Z")
  );
  const summary = new WeeklySummary(
    hitLog,
    async (text) => {
      if (failPost) {
        throw new Error("room down");
      }
      posts.push(text);
    },
    () => now,
    {
      set: (fn, ms) => {
        const t = { fn, ms, cleared: false };
        timers.push(t);
        return t;
      },
      clear: (h) => {
        (h as Timer).cleared = true;
      },
    },
    (m) => errors.push(m)
  );
  return {
    summary,
    hitLog,
    timers,
    posts,
    errors,
    setNow: (d: string) => (now = new Date(d)),
  };
}

describe("WeeklySummaryTest", function () {
  it("the next fire time is the coming Monday 09:00 +05:30, also when now is Monday 09:00:01", function () {
    // 2026-12-14 is a Monday; 09:00 IST is 03:30 UTC
    expect(nextFireTime(new Date("2026-12-09T10:00:00Z")).toISOString()).toBe(
      "2026-12-14T03:30:00.000Z"
    );
    expect(nextFireTime(new Date("2026-12-14T03:30:00Z")).toISOString()).toBe(
      "2026-12-21T03:30:00.000Z"
    );
    expect(nextFireTime(new Date("2026-12-14T03:30:01Z")).toISOString()).toBe(
      "2026-12-21T03:30:00.000Z"
    );
    expect(nextFireTime(new Date("2026-12-14T03:29:59Z")).toISOString()).toBe(
      "2026-12-14T03:30:00.000Z"
    );
  });
  it("the summary text for a fixture week matches the wording exactly and holds no digits other than the counts and the date", function () {
    const text = summaryText(WEEK, "2026-12-07");
    expect(text).toBe(
      "Moderation, week of 2026-12-07: 5 possible messages in 2 rooms. Phone numbers 3, social names 1, social links 1, other links 2, counted but not marked 1. Report only: nothing was changed."
    );
  });
  it("a protection in a removing mode is named in plain words, not as a report-only week", function () {
    const text = summaryText(
      {
        ...WEEK,
        removedBy: { ContactInfoRedaction: 2, LinkScanProtection: 1 },
      },
      "2026-12-07"
    );
    expect(text).toContain(
      "Messages were removed (contact details: 2, links: 1)."
    );
    expect(text).not.toContain("nothing was changed");
  });
  it("a zero week still posts (so silence means the bot is down, not that nothing happened)", async function () {
    const h = harness();
    await h.summary.fire(new Date("2026-12-14T03:30:00Z"));
    expect(h.posts).toEqual([
      "Moderation, week of 2026-12-07: 0 possible messages in 0 rooms. Phone numbers 0, social names 0, social links 0, other links 0, counted but not marked 0. Report only: nothing was changed.",
    ]);
  });
  it("counts for the previous ISO week only", async function () {
    const h = harness();
    await h.hitLog.record({
      roomID: ROOM_ID,
      eventID: "$a" as StringEventID,
      kinds: ["phone"],
      protection: "ContactInfoRedaction",
      mode: "report",
    }); // recorded on 2026-12-09, ISO week 50
    await h.summary.fire(new Date("2026-12-14T03:30:00Z")); // reports week 50
    await h.summary.fire(new Date("2026-12-21T03:30:00Z")); // reports week 51
    expect(h.posts[0]).toContain(
      "1 possible messages in 1 rooms. Phone numbers 1,"
    );
    expect(h.posts[1]).toContain("week of 2026-12-14: 0 possible");
  });
  it("two protections starting the timer produce one message", function () {
    const h = harness();
    h.summary.start();
    h.summary.start();
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]?.ms).toBe(
      new Date("2026-12-14T03:30:00Z").getTime() -
        new Date("2026-12-14T04:00:00Z").getTime() +
        7 * 86_400_000
    );
  });
  it("a management-room failure is logged and the timer is rearmed", async function () {
    const h = harness("2026-12-14T03:00:00Z", true);
    h.summary.start();
    await h.summary.fire(new Date("2026-12-14T03:30:00Z"));
    expect(h.errors).toHaveLength(1);
    expect(h.errors[0]).not.toContain("room down");
    expect(h.timers).toHaveLength(2);
    expect(h.timers[1]?.cleared).toBe(false);
  });
  it("the timer is cleared on disable, and only when the last protection goes", function () {
    const h = harness();
    h.summary.start();
    h.summary.start();
    h.summary.stop();
    expect(h.timers[0]?.cleared).toBe(false);
    h.summary.stop();
    expect(h.timers[0]?.cleared).toBe(true);
  });
});
