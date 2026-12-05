// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import {
  ActionResult,
  EventConsequences,
  EventWithMixins,
  Ok,
  RoomMessageSender,
  isError,
} from "@the-draupnir-project/matrix-protection-suite";
import {
  StringRoomID,
  userLocalpart,
} from "@the-draupnir-project/matrix-basic-types";
import {
  DetectHooks,
  DetectSettings,
  FeedLookup,
  detect,
  kit as builtInKit,
} from "../moderation-kit";
import type { ChatSafetyView } from "../chat-safety/settingsClient";
import { buildExtracted } from "../moderation-kit/extract";
import { HandledEvents } from "./HandledEvents";
import { HitLog, ModerationMode } from "./HitLog";
import { WeeklySummary } from "./WeeklySummary";
import { NOTICES_PER_ROOM_PER_MINUTE, WINDOW_MS } from "./ModerationLimits";
import {
  Judgement,
  ModerationScope,
  SUSPECT_KINDS,
  judgeEvent,
} from "./ModerationJudge";

export type ModerationOptions = DetectSettings & {
  mode: ModerationMode;
  warningText: string;
  exemptUsers: string[];
};

export type ModerationRuntime = {
  protection: string;
  scope: ModerationScope;
  selfUserID: string;
  /** The bot's global no-op flag: when true the mode is report whatever it says. */
  isNoop: () => boolean;
  eventConsequences: EventConsequences;
  roomMessageSender: RoomMessageSender;
  hitLog: HitLog;
  handled: HandledEvents;
  /** The shared weekly summary; started by the factory, stopped on disable. */
  summary?: WeeklySummary | undefined;
  feeds: () => FeedLookup | null;
  /**
   * The chat safety settings client, when it is configured. Undefined means
   * everything below behaves exactly as it did before the client existed.
   */
  chatSafety?: ChatSafetyView | undefined;
  log: { error(...args: unknown[]): void };
  /** Test hook only. */
  hooks?: DetectHooks | undefined;
  /** Test hook only: the clock for the notice throttle, in ms. */
  now?: (() => number) | undefined;
};

/** Notice times per room, shared by both protections through their shared handled set. */
const noticeTimes = new WeakMap<HandledEvents, Map<string, number[]>>();

const pendingBy = new WeakMap<HandledEvents, Set<Promise<unknown>>>();
const track = (key: HandledEvents, work: Promise<unknown>): void => {
  let set = pendingBy.get(key);
  if (set === undefined) {
    set = new Set();
    pendingBy.set(key, set);
  }
  const mine = set;
  mine.add(work);
  void work.finally(() => mine.delete(work));
};
/** Resolves when every notice and hit line started for this shared set has finished (tests). */
export async function settleModeration(key: HandledEvents): Promise<void> {
  const set = pendingBy.get(key);
  while (set !== undefined && set.size > 0) {
    await Promise.all([...set]);
  }
}

const REMOVE_REASON = "Contact details or a link were in this message";

/**
 * The flow both protections share. Report mode (the default, and forced by the
 * global no-op flag) only counts. Nothing here logs message text or the sender.
 */
export class ModerationHandler {
  constructor(
    private readonly options: ModerationOptions,
    private readonly runtime: ModerationRuntime
  ) {}

  public async handleEvent(
    event: EventWithMixins
  ): Promise<ActionResult<void>> {
    const rt = this.runtime;
    const live = this.liveOptions();
    if (live === "off") {
      return Ok(undefined); // the effective mode is off: nothing is judged or counted
    }
    const options = live === null ? this.options : live.options;
    const judgement = judgeEvent(event, {
      selfUserID: rt.selfUserID,
      exemptUsers: this.options.exemptUsers,
      settings: options,
      feeds: rt.feeds(),
      scope: rt.scope,
      onFailure: () => {
        rt.log.error("The detector failed; the message was let through");
      },
      hooks: rt.hooks,
    });
    if (judgement === null) {
      return Ok(undefined);
    }
    const actionable = judgement.kinds.some((k) => !SUSPECT_KINDS.includes(k));
    const mode: ModerationMode =
      !actionable || rt.isNoop() || live?.reportOnly === true
        ? "report"
        : this.options.mode;
    const roomID = event.sourceEvent.room_id;
    const eventID = event.sourceEvent.event_id;
    const hit = {
      roomID,
      eventID,
      kinds: judgement.kinds,
      protection: rt.protection,
    };
    if (mode === "report") {
      await rt.hitLog.record({ ...hit, mode });
      return Ok(undefined);
    }
    if (!rt.handled.claim(eventID)) {
      return Ok(undefined);
    }
    // Redact first. Nothing that follows (notices, the management-room line)
    // can delay or undo it, and a failure here is reported as a failure.
    const result = await rt.eventConsequences.consequenceForEvent(
      roomID,
      eventID,
      REMOVE_REASON
    );
    if (isError(result)) {
      rt.handled.release(eventID);
      rt.log.error("A message could not be removed");
      await rt.hitLog.record({ ...hit, mode, failed: true });
      return result;
    }
    // The notices and the management-room line are not awaited: a slow or
    // rate-limited send must not hold up the next message. Both are bounded by
    // the throttles and neither can throw.
    track(
      rt.handled,
      this.notify(roomID, event, judgement, mode, options)
        .catch(() => undefined)
        .then(() => rt.hitLog.record({ ...hit, mode }))
        .catch(() => undefined)
    );
    return Ok(undefined);
  }

  /**
   * With the settings client on: "off" (do nothing), or the options with the
   * published kit and whether the effective mode only reports. One read of each
   * per event. A kit placeholder the operator did not change is the published
   * one. Null when the client is not configured.
   */
  private liveOptions():
    | "off"
    | { options: ModerationOptions; reportOnly: boolean }
    | null {
    const cs = this.runtime.chatSafety;
    if (cs === undefined) {
      return null;
    }
    const mode = cs.mode();
    if (mode === "off") {
      return "off";
    }
    const options: ModerationOptions = { ...this.options, kit: cs.kit() };
    if (options.contactPlaceholder === builtInKit.contact_placeholder) {
      delete options.contactPlaceholder;
    }
    if (options.linkPlaceholder === builtInKit.link_placeholder) {
      delete options.linkPlaceholder;
    }
    return { options, reportOnly: mode === "report" };
  }

  private noticeAllowed(roomID: StringRoomID): boolean {
    const rt = this.runtime;
    const now = (rt.now ?? Date.now)();
    let rooms = noticeTimes.get(rt.handled);
    if (rooms === undefined) {
      rooms = new Map();
      noticeTimes.set(rt.handled, rooms);
    }
    const recent = (rooms.get(roomID) ?? []).filter((t) => now - t < WINDOW_MS);
    if (recent.length >= NOTICES_PER_ROOM_PER_MINUTE) {
      rooms.set(roomID, recent);
      return false;
    }
    recent.push(now);
    rooms.set(roomID, recent);
    return true;
  }

  private async notify(
    roomID: StringRoomID,
    event: EventWithMixins,
    judgement: Judgement,
    mode: ModerationMode,
    options: ModerationOptions
  ): Promise<void> {
    const rt = this.runtime;
    const send = async (body: string): Promise<void> => {
      const sent = await rt.roomMessageSender.sendMessage(roomID, {
        msgtype: "m.notice",
        body,
        // An explicit empty m.mentions switches the legacy body-matching push
        // rules off, so nothing in a notice can ping anyone.
        "m.mentions": {},
      });
      if (isError(sent)) {
        rt.log.error("A notice could not be sent");
      }
    };
    if (!this.noticeAllowed(roomID)) {
      return; // throttled: the message is already removed and the hit is counted
    }
    await send(options.warningText);
    if (mode === "redact_and_repost") {
      const repost = this.repostText(event, judgement, options);
      if (repost === null) {
        rt.log.error("A message was removed but not posted again");
        return;
      }
      await send(defang(repost));
    }
  }

  /**
   * "<account name> wrote: <cleaned text>". The display name is never read
   * (the sender controls it); the account name and the final string are both
   * run through the detector, and the repost is skipped if anything is found.
   */
  private repostText(
    event: EventWithMixins,
    judgement: Judgement,
    options: ModerationOptions
  ): string | null {
    const mask = (text: string): string | null => {
      const result = detect(buildExtracted({ body: text }), options);
      return result.failed ? null : (result.masked.body ?? null);
    };
    const name = mask(userLocalpart(event.sourceEvent.sender));
    const text = judgement.masked.new_body ?? judgement.masked.body ?? "";
    if (name === null) {
      return null;
    }
    const final = `${name} wrote: ${text}`;
    const check = detect(buildExtracted({ body: final }), options);
    return check.failed || check.findings.length > 0 ? null : final;
  }
}

/**
 * A zero-width space after every "@" so reposted text cannot become a mention
 * token (@room, @user:server) in a message the bot authors.
 */
function defang(text: string): string {
  return text.replaceAll("@", "@\u200b");
}
