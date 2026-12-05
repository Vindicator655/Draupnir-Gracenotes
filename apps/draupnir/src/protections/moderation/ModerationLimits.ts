// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

/** Bot notices (warning and repost) per room per minute; removals are never limited. */
export const NOTICES_PER_ROOM_PER_MINUTE = 3;
/** Management-room hit lines per minute; the rest are folded into one count line. */
export const HIT_LINES_PER_MINUTE = 20;
export const WINDOW_MS = 60_000;
