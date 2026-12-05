// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as fs from "fs";
import {
  Permalinks,
  StringEventID,
  StringRoomID,
} from "@the-draupnir-project/matrix-basic-types";
import { FindingKind } from "../moderation-kit";
import { HIT_LINES_PER_MINUTE, WINDOW_MS } from "./ModerationLimits";

export type ModerationMode = "report" | "redact" | "redact_and_repost";

export type Hit = {
  roomID: StringRoomID;
  eventID: StringEventID;
  kinds: FindingKind[];
  protection: string;
  mode: ModerationMode;
  /** The redaction was tried and failed (missing permission, server error). */
  failed?: boolean | undefined;
};

/** Counts for one ISO week. Counts only: no text, no sender. */
export type WeekCounts = {
  events: number;
  rooms: string[];
  kinds: Partial<Record<FindingKind, number>>;
  /** Events handled in a mode that changed the message, by protection. */
  removedBy: Record<string, number>;
  /** Removals that were tried and failed. */
  failed?: number;
};

type CountsFile = Record<string, WeekCounts>;

const WORDS: Record<FindingKind, string> = {
  phone: "phone number",
  phone_suspect: "long number",
  handle: "social media name",
  handle_suspect: "name starting with @",
  social_link: "social media link",
  shortener: "shortened link",
  feed: "link from a block list",
  unknown_link: "link",
  mismatch: "link that hides where it goes",
  scheme: "unusual link",
  host_form: "unusual link address",
};

const MODE_WORDS: Record<ModerationMode, string> = {
  report: "report only",
  redact: "removed",
  redact_and_repost: "removed and posted again",
};

/** ISO 8601 week, for example 2026-W50. */
export function isoWeek(date: Date): string {
  const day = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * Writes one plain-words line to the management room per hit and keeps weekly
 * counts in a small file so a restart does not lose the week. It never receives
 * the message text or the sender, and never throws: a failure is reported once.
 */
export class HitLog {
  private counts: CountsFile = {};
  private readonly seen = new Set<string>();
  private lineFailed = false;
  private fileFailed = false;
  private windowStart = 0;
  private windowLines = 0;
  private suppressed = 0;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly writeLine: (line: string) => Promise<void>,
    private readonly filePath: string | null,
    private readonly now: () => Date = () => new Date(),
    private readonly reportError: (message: string) => void = () => undefined
  ) {
    if (filePath !== null) {
      this.counts = this.load(filePath);
    }
  }

  /**
   * A missing file is a fresh start. A file that is not the expected shape is
   * set aside (never overwritten) and reported once, then counting starts empty.
   */
  private load(filePath: string): CountsFile {
    let text: string;
    try {
      text = fs.readFileSync(filePath, "utf8");
    } catch {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (isCountsFile(parsed)) {
        return parsed;
      }
    } catch {
      // fall through to set-aside
    }
    try {
      fs.renameSync(filePath, `${filePath}.corrupt`);
    } catch {
      // the next save replaces it; the report below still happens
    }
    this.reportError(
      "The moderation counts file was not readable and was set aside"
    );
    return {};
  }

  public week(isoWeekName: string): WeekCounts | undefined {
    return this.counts[isoWeekName];
  }

  public async record(hit: Hit): Promise<void> {
    try {
      this.count(hit);
      await this.writeHitLine(hit);
    } catch {
      this.reportError("A moderation hit could not be recorded");
    }
    await this.save();
  }

  private async writeHitLine(hit: Hit): Promise<void> {
    const now = this.now().getTime();
    if (now - this.windowStart >= WINDOW_MS) {
      const folded = this.suppressed;
      this.windowStart = now;
      this.windowLines = 0;
      this.suppressed = 0;
      if (folded > 0) {
        await this.send(
          `${folded} more possible messages in the last minute were counted but not listed.`
        );
      }
    }
    if (this.windowLines >= HIT_LINES_PER_MINUTE) {
      this.suppressed++;
      return;
    }
    this.windowLines++;
    const words = [...new Set(hit.kinds.map((k) => WORDS[k]))].join(", ");
    const link = Permalinks.forEvent(hit.roomID, hit.eventID, []);
    const how =
      hit.failed === true ? "could not be removed" : MODE_WORDS[hit.mode];
    await this.send(`Possible ${words} in a message (${how}): ${link}`);
  }

  private async send(line: string): Promise<void> {
    try {
      await this.writeLine(line);
    } catch {
      if (!this.lineFailed) {
        this.lineFailed = true;
        this.reportError("The moderation hit line could not be sent");
      }
    }
  }

  private count(hit: Hit): void {
    const week = (this.counts[isoWeek(this.now())] ??= {
      events: 0,
      rooms: [],
      kinds: {},
      removedBy: {},
    });
    if (!this.seen.has(hit.eventID)) {
      this.seen.add(hit.eventID);
      if (this.seen.size > 1000) {
        const oldest = this.seen.values().next().value;
        if (oldest !== undefined) {
          this.seen.delete(oldest);
        }
      }
      week.events++;
      if (!week.rooms.includes(hit.roomID)) {
        week.rooms.push(hit.roomID);
      }
    }
    for (const kind of hit.kinds) {
      week.kinds[kind] = (week.kinds[kind] ?? 0) + 1;
    }
    if (hit.failed === true) {
      week.failed = (week.failed ?? 0) + 1;
    } else if (hit.mode !== "report") {
      week.removedBy[hit.protection] =
        (week.removedBy[hit.protection] ?? 0) + 1;
    }
  }

  /** One write at a time, so two saves can never interleave into a broken file. */
  private save(): Promise<void> {
    if (this.filePath === null) {
      return Promise.resolve();
    }
    const path = this.filePath;
    this.saving = this.saving.then(async () => {
      try {
        await fs.promises.writeFile(path, JSON.stringify(this.counts), {
          mode: 0o600,
        });
      } catch {
        if (!this.fileFailed) {
          this.fileFailed = true;
          this.reportError("The moderation counts file could not be written");
        }
      }
    });
    return this.saving;
  }
}

function isCountsFile(value: unknown): value is CountsFile {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const isCount = (n: unknown): boolean =>
    typeof n === "number" && Number.isFinite(n) && n >= 0;
  return Object.values(value).every((w: unknown) => {
    if (typeof w !== "object" || w === null) {
      return false;
    }
    const week = w as Record<string, unknown>;
    const record = (r: unknown): boolean =>
      typeof r === "object" &&
      r !== null &&
      !Array.isArray(r) &&
      Object.values(r).every(isCount);
    return (
      isCount(week["events"]) &&
      Array.isArray(week["rooms"]) &&
      week["rooms"].every((x) => typeof x === "string") &&
      record(week["kinds"]) &&
      record(week["removedBy"]) &&
      (week["failed"] === undefined || isCount(week["failed"]))
    );
  });
}
