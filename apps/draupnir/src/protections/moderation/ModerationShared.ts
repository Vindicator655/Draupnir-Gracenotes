// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as path from "path";
import { LogLevel } from "@vector-im/matrix-bot-sdk";
import { Logger } from "@the-draupnir-project/matrix-protection-suite";
import { Draupnir } from "../../Draupnir";
import { ChatSafety, readChatSafetyEnv } from "../chat-safety/settingsClient";
import { VectorFile } from "../chat-safety/vectorCheck";
import vectors from "../moderation-kit/vectors.json";
import { HandledEvents } from "./HandledEvents";
import { HitLog } from "./HitLog";
import { WeeklySummary } from "./WeeklySummary";

const log = new Logger("Moderation");

export type ModerationShared = {
  hitLog: HitLog;
  handled: HandledEvents;
  summary: WeeklySummary;
  /** The settings client; null when MODERATION_SETTINGS_URL or the secret is blank (everything is then unchanged). */
  chatSafety: ChatSafety | null;
};

const shared = new WeakMap<Draupnir, ModerationShared>();

function startable(): ChatSafety | null {
  const config = readChatSafetyEnv(process.env, (m) => {
    log.warn(m);
  });
  return config === null
    ? null
    : new ChatSafety(config, undefined, vectors as unknown as VectorFile, {
        log: (m) => {
          log.info(m);
        },
      });
}

const users = new WeakMap<ChatSafety, number>();
/** Both protections share one client: it starts with the first and stops with the last. */
export function acquireChatSafety(client: ChatSafety | null): void {
  if (client !== null) {
    users.set(client, (users.get(client) ?? 0) + 1);
    client.start();
  }
}
export function releaseChatSafety(client: ChatSafety | null): void {
  if (client !== null) {
    const n = (users.get(client) ?? 1) - 1;
    users.set(client, n);
    if (n <= 0) {
      client.stop();
    }
  }
}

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
      chatSafety: startable(),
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
