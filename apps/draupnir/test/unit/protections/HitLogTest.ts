// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import expect from "expect";
import { StringEventID } from "@the-draupnir-project/matrix-basic-types";
import { HitLog, isoWeek } from "../../../src/protections/moderation/HitLog";
import { ROOM_ID, SENDER } from "./moderation-event-fixtures";
import { loadVectors } from "./moderation-kit-fixtures";

function tmpFile(): string {
  return path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "hitlog-")),
    "moderation-counts.json"
  );
}

describe("HitLogTest", function () {
  it("one line per hit with the permalink and plain-words kinds", async function () {
    const lines: string[] = [];
    const log = new HitLog(async (l) => void lines.push(l), tmpFile());
    await log.record({
      roomID: ROOM_ID,
      eventID: "$e1" as StringEventID,
      kinds: ["phone"],
      protection: "ContactInfoRedaction",
      mode: "report",
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      "Possible phone number in a message (report only)"
    );
    expect(lines[0]).toContain("%24e1");
    expect(lines[0]).not.toMatch(/\bphone_suspect\b|\bunknown_link\b/);
  });
  it("no message text and no sender id appears in the line or the counts file", async function () {
    const body = loadVectors().text_cases[0]?.input.body ?? "";
    const lines: string[] = [];
    const file = tmpFile();
    const log = new HitLog(async (l) => void lines.push(l), file);
    await log.record({
      roomID: ROOM_ID,
      eventID: "$e1" as StringEventID,
      kinds: ["phone"],
      protection: "ContactInfoRedaction",
      mode: "redact",
    });
    const everything = lines.join("\n") + fs.readFileSync(file, "utf8");
    for (const secret of [body, "9876543210", SENDER, "teacher"]) {
      expect(everything).not.toContain(secret);
    }
  });
  it("counts add up per ISO week and survive a reload from the file", async function () {
    const file = tmpFile();
    let now = new Date("2026-12-07T10:00:00Z"); // Monday of ISO week 50
    const make = () =>
      new HitLog(
        async () => undefined,
        file,
        () => now
      );
    const log = make();
    const hit = (eventID: string, kinds: ("phone" | "handle")[]) =>
      log.record({
        roomID: ROOM_ID,
        eventID: eventID as StringEventID,
        kinds,
        protection: "ContactInfoRedaction",
        mode: "report",
      });
    await hit("$a", ["phone", "phone"]);
    await hit("$b", ["handle"]);
    now = new Date("2026-12-14T10:00:00Z");
    await hit("$c", ["phone"]);
    expect(isoWeek(new Date("2026-12-07T10:00:00Z"))).toBe("2026-W50");
    const reloaded = make();
    const week50 = reloaded.week("2026-W50");
    expect(week50?.events).toBe(2);
    expect(week50?.kinds).toEqual({ phone: 2, handle: 1 });
    expect(week50?.rooms).toEqual([ROOM_ID]);
    expect(reloaded.week("2026-W51")?.kinds).toEqual({ phone: 1 });
  });
  it("a write failure to the counts file is logged once and does not throw", async function () {
    const errors: string[] = [];
    const log = new HitLog(
      async () => undefined,
      "/nonexistent-dir-for-test/x/counts.json",
      () => new Date(),
      (m) => errors.push(m)
    );
    for (const id of ["$1", "$2"]) {
      await log.record({
        roomID: ROOM_ID,
        eventID: id as StringEventID,
        kinds: ["phone"],
        protection: "ContactInfoRedaction",
        mode: "report",
      });
    }
    expect(errors).toHaveLength(1);
  });
  it("a management-room failure is logged once and does not throw", async function () {
    const errors: string[] = [];
    const log = new HitLog(
      async () => {
        throw new Error("room down");
      },
      tmpFile(),
      () => new Date(),
      (m) => errors.push(m)
    );
    for (const id of ["$1", "$2"]) {
      await log.record({
        roomID: ROOM_ID,
        eventID: id as StringEventID,
        kinds: ["phone"],
        protection: "ContactInfoRedaction",
        mode: "report",
      });
    }
    expect(errors).toHaveLength(1);
    expect(errors[0]).not.toContain("room down");
  });
  it("a counts file that is null, the wrong shape or not JSON is set aside, reported once, and does not crash record", async function () {
    for (const content of [
      "null",
      '{"2026-W50":{"events":"x"}}',
      "{not json",
      "[]",
    ]) {
      const file = tmpFile();
      fs.writeFileSync(file, content);
      const errors: string[] = [];
      const log = new HitLog(
        async () => undefined,
        file,
        () => new Date(),
        (m) => errors.push(m)
      );
      expect(errors).toHaveLength(1);
      expect(fs.readFileSync(`${file}.corrupt`, "utf8")).toBe(content);
      await log.record({
        roomID: ROOM_ID,
        eventID: "$e1" as StringEventID,
        kinds: ["phone"],
        protection: "ContactInfoRedaction",
        mode: "report",
      });
      const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<
        string,
        unknown
      >;
      expect(Object.keys(saved)).toHaveLength(1);
    }
  });
  it("many records at once leave one valid counts file", async function () {
    const file = tmpFile();
    const log = new HitLog(async () => undefined, file);
    await Promise.all(
      Array.from({ length: 50 }, (_, k) =>
        log.record({
          roomID: ROOM_ID,
          eventID: `$e${k}` as StringEventID,
          kinds: ["phone"],
          protection: "ContactInfoRedaction",
          mode: "report",
        })
      )
    );
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as Record<
      string,
      { events: number }
    >;
    expect(Object.values(saved)[0]?.events).toBe(50);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});
