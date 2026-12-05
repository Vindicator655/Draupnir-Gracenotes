// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { FindingKind } from "../moderation-kit";
import { HitLog, WeekCounts, isoWeek } from "./HitLog";

const DAY = 86_400_000;
/** 09:00 India time (UTC+05:30, a fixed offset: no time zone data) is 03:30 UTC. */
const FIRE_UTC_MS = (3 * 60 + 30) * 60_000;
const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;
const MONDAY = 1;

export type Scheduler = {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

const realScheduler: Scheduler = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => {
    clearTimeout(h as NodeJS.Timeout);
  },
};

/** The coming Monday 09:00 +05:30, strictly after `now`. */
export function nextFireTime(now: Date): Date {
  const day = new Date(now.getTime());
  day.setUTCHours(0, 0, 0, 0);
  for (let i = 0; i < 8; i++) {
    const candidate = new Date(day.getTime() + i * DAY + FIRE_UTC_MS);
    if (
      candidate.getUTCDay() === MONDAY &&
      candidate.getTime() > now.getTime()
    ) {
      return candidate;
    }
  }
  throw new Error("unreachable");
}

const sum = (counts: WeekCounts, kinds: FindingKind[]): number =>
  kinds.reduce((n, k) => n + (counts.kinds[k] ?? 0), 0);

const REMOVED_WORDS: Record<string, string> = {
  ContactInfoRedaction: "contact details",
  LinkScanProtection: "links",
};

/** The Monday message. Counts and a date only: no room, sender or text. */
export function summaryText(counts: WeekCounts, weekOf: string): string {
  const removed = Object.entries(counts.removedBy);
  const ending =
    removed.length === 0
      ? "Report only: nothing was changed."
      : `Messages were removed (${removed
          .map(([name, n]) => `${REMOVED_WORDS[name] ?? "other"}: ${n}`)
          .join(", ")}).`;
  const failed =
    (counts.failed ?? 0) > 0 ? ` ${counts.failed} could not be removed.` : "";
  return (
    `Moderation, week of ${weekOf}: ${counts.events} possible messages in ${counts.rooms.length} rooms. ` +
    `Phone numbers ${sum(counts, ["phone"])}, social names ${sum(counts, ["handle"])}, ` +
    `social links ${sum(counts, ["social_link"])}, ` +
    `other links ${sum(counts, ["shortener", "feed", "unknown_link", "mismatch", "scheme", "host_form"])}, ` +
    `counted but not marked ${sum(counts, ["phone_suspect", "handle_suspect"])}. ${ending}${failed}`
  );
}

/**
 * Posts one plain message to the management room every Monday 09:00 India time,
 * even for a quiet week, so silence means the bot is down. Both protections
 * call `start`; the first one arms the timer and the last `stop` clears it.
 */
export class WeeklySummary {
  private handle: unknown = null;
  private users = 0;

  constructor(
    private readonly hitLog: HitLog,
    private readonly post: (text: string) => Promise<void>,
    private readonly now: () => Date = () => new Date(),
    private readonly scheduler: Scheduler = realScheduler,
    private readonly reportError: (message: string) => void = () => undefined
  ) {}

  public start(): void {
    this.users++;
    if (this.users === 1) {
      this.arm();
    }
  }

  public stop(): void {
    if (this.users > 0 && --this.users === 0 && this.handle !== null) {
      this.scheduler.clear(this.handle);
      this.handle = null;
    }
  }

  private arm(): void {
    const slot = nextFireTime(this.now());
    this.handle = this.scheduler.set(() => {
      void this.fire(slot);
    }, slot.getTime() - this.now().getTime());
  }

  /** Posts the summary of the week that ended at `slot`, then re-arms. */
  public async fire(slot: Date): Promise<void> {
    const week = isoWeek(new Date(slot.getTime() - DAY));
    const weekOf = new Date(slot.getTime() - 7 * DAY + IST_OFFSET_MS)
      .toISOString()
      .slice(0, 10);
    const counts = this.hitLog.week(week) ?? {
      events: 0,
      rooms: [],
      kinds: {},
      removedBy: {},
    };
    try {
      await this.post(summaryText(counts, weekOf));
    } catch {
      this.reportError("The weekly moderation summary could not be sent");
    }
    if (this.users > 0) {
      this.arm();
    }
  }
}
