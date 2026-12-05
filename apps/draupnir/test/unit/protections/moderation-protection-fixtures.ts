// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import {
  ActionError,
  Ok,
  ProtectedRoomsSet,
  RoomMessageSender,
  EventConsequences,
} from "@the-draupnir-project/matrix-protection-suite";
import {
  StringEventID,
  StringRoomID,
  StringUserID,
} from "@the-draupnir-project/matrix-basic-types";
import { createMock } from "ts-auto-mock";
import { HandledEvents } from "../../../src/protections/moderation/HandledEvents";
import { HitLog } from "../../../src/protections/moderation/HitLog";

export const SELF = "@bot:example.org" as StringUserID;

export type Recorder = {
  redactions: {
    roomID: StringRoomID;
    eventID: StringEventID;
    reason: string;
  }[];
  messages: string[];
  /** The whole content of every message sent. */
  contents: Record<string, unknown>[];
  lines: string[];
  errors: string[];
  failRedaction: boolean;
  noop: boolean;
  handled: HandledEvents;
  hitLog: HitLog;
  roomsSet: ProtectedRoomsSet;
  consequences: EventConsequences;
  sender: RoomMessageSender;
  log: { error: (...args: unknown[]) => void };
};

/** Fakes for everything a moderation protection touches, recording what it does. */
export function makeRecorder(): Recorder {
  const r = {
    redactions: [],
    messages: [],
    contents: [],
    lines: [],
    errors: [],
    failRedaction: false,
    noop: false,
    handled: new HandledEvents(),
    hitLog: undefined as unknown as HitLog,
    roomsSet: createMock<ProtectedRoomsSet>({ userID: SELF }),
    consequences: undefined as unknown as EventConsequences,
    sender: undefined as unknown as RoomMessageSender,
    log: { error: (...args: unknown[]) => void r.errors.push(args.join(" ")) },
  } as Recorder;
  r.hitLog = new HitLog(
    async (line) => void r.lines.push(line),
    null,
    () => new Date(),
    (m) => r.errors.push(m)
  );
  r.consequences = createMock<EventConsequences>({
    consequenceForEvent: async (roomID, eventID, reason) => {
      if (r.failRedaction) {
        return ActionError.Result("redaction refused");
      }
      r.redactions.push({ roomID, eventID, reason });
      return Ok(undefined);
    },
  });
  r.sender = {
    sendMessage: async (_roomID: StringRoomID, content: unknown) => {
      r.messages.push((content as { body: string }).body);
      r.contents.push(content as Record<string, unknown>);
      return Ok("$sent" as StringEventID);
    },
  } as unknown as RoomMessageSender;
  return r;
}
