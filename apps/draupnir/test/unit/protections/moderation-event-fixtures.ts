// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { StringRoomID } from "@the-draupnir-project/matrix-basic-types";
import {
  DefaultMixinExtractor,
  EventWithMixins,
  RoomEvent,
} from "@the-draupnir-project/matrix-protection-suite";

export const ROOM_ID = "!room:example.org" as StringRoomID;
export const SENDER = "@teacher:example.org";

/** A parsed m.room.message (or another type) with the given content. */
export function messageEvent(
  content: Record<string, unknown>,
  options: { sender?: string; type?: string; eventID?: string } = {}
): EventWithMixins {
  return DefaultMixinExtractor.parseEvent({
    content,
    type: options.type ?? "m.room.message",
    sender: options.sender ?? SENDER,
    room_id: ROOM_ID,
    event_id: options.eventID ?? "$event1",
  } as unknown as RoomEvent);
}
