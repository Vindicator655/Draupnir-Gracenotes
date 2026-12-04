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

export type ModerationMode = "report" | "redact" | "redact_and_repost";

export type Hit = {
  roomID: StringRoomID;
  eventID: StringEventID;
  kinds: FindingKind[];
  protection: string;
  mode: ModerationMode;
};

/** Counts for one ISO week. Counts only: no text, no sender. */
export type WeekCounts = {
  events: number;
  rooms: string[];
  kinds: Partial<Record<FindingKind, number>>;
  /** Events handled in a mode that changed the message, by protection. */
  removedBy: Record<string, number>;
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

  constructor(
    private readonly writeLine: (line: string) => Promise<void>,
    private readonly filePath: string | null,
    private readonly now: () => Date = () => new Date(),
    private readonly reportError: (message: string) => void = () => undefined
  ) {
    if (filePath !== null) {
      try {
        this.counts = JSON.parse(
          fs.readFileSync(filePath, "utf8")
        ) as CountsFile;
      } catch {
        this.counts = {};
      }
    }
  }

  public week(isoWeekName: string): WeekCounts | undefined {
    return this.counts[isoWeekName];
  }

  public async record(hit: Hit): Promise<void> {
    this.count(hit);
    const words = [...new Set(hit.kinds.map((k) => WORDS[k]))].join(", ");
    const link = Permalinks.forEvent(hit.roomID, hit.eventID, []);
    try {
      await this.writeLine(
        `Possible ${words} in a message (${MODE_WORDS[hit.mode]}): ${link}`
      );
    } catch {
      if (!this.lineFailed) {
        this.lineFailed = true;
        this.reportError("The moderation hit line could not be sent");
      }
    }
    await this.save();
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
    if (hit.mode !== "report") {
      week.removedBy[hit.protection] =
        (week.removedBy[hit.protection] ?? 0) + 1;
    }
  }

  private async save(): Promise<void> {
    if (this.filePath === null) {
      return;
    }
    try {
      await fs.promises.writeFile(this.filePath, JSON.stringify(this.counts));
    } catch {
      if (!this.fileFailed) {
        this.fileFailed = true;
        this.reportError("The moderation counts file could not be written");
      }
    }
  }
}
