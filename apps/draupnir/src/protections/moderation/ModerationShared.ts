// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as path from "path";
import { LogLevel } from "@vector-im/matrix-bot-sdk";
import { Logger } from "@the-draupnir-project/matrix-protection-suite";
import { Draupnir } from "../../Draupnir";
import { HandledEvents } from "./HandledEvents";
import { HitLog } from "./HitLog";
import { WeeklySummary } from "./WeeklySummary";

const log = new Logger("Moderation");

export type ModerationShared = {
  hitLog: HitLog;
  handled: HandledEvents;
  summary: WeeklySummary;
};

const shared = new WeakMap<Draupnir, ModerationShared>();

/** One hit log and one handled-event guard per bot, shared by both protections. */
export function moderationSharedFor(draupnir: Draupnir): ModerationShared {
  let existing = shared.get(draupnir);
  if (existing === undefined) {
    const hitLog = new HitLog(
      async (line) =>
        draupnir.managementRoomOutput.logMessage(
          LogLevel.INFO,
          "Moderation",
          line
        ),
      path.join(draupnir.config.dataPath, "moderation-counts.json"),
      () => new Date(),
      (message) => {
        log.error(message);
      }
    );
    existing = {
      hitLog,
      handled: new HandledEvents(),
      summary: new WeeklySummary(
        hitLog,
        async (text) =>
          draupnir.managementRoomOutput.logMessage(
            LogLevel.INFO,
            "Moderation",
            text
          ),
        () => new Date(),
        undefined,
        (message) => {
          log.error(message);
        }
      ),
    };
    shared.set(draupnir, existing);
  }
  return existing;
}

export const moderationLog = log;
