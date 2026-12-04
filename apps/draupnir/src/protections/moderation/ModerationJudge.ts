// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { EventWithMixins } from "@the-draupnir-project/matrix-protection-suite";
import {
  DetectHooks,
  DetectSettings,
  FeedLookup,
  Field,
  FindingKind,
  detect,
} from "../moderation-kit";
import { extractTexts } from "../moderation-kit/extract";

/** The sender notice, approved by the owner (ND4). It holds no digits and no link. */
export const DEFAULT_WARNING_TEXT =
  "A phone number, social media name or link was in your message, so that part was removed. Please keep contact with families inside the school's own tools.";

export type ModerationScope = "contact" | "links";

export type Judgement = {
  kinds: FindingKind[];
  fields: Field[];
  /** Masked copy of each field that was present. Never logged. */
  masked: Partial<Record<Field, string>>;
  /** True when any finding is in an edit's m.new_content. */
  edited: boolean;
};

export type JudgeContext = {
  selfUserID: string;
  exemptUsers: string[];
  settings: DetectSettings;
  feeds: FeedLookup | null;
  scope: ModerationScope;
  /** Called once when the detector failed (the event is let through). */
  onFailure?: () => void;
  /** Test hook only. */
  hooks?: DetectHooks | undefined;
};

const CONTACT_KINDS: FindingKind[] = [
  "phone",
  "phone_suspect",
  "handle",
  "handle_suspect",
  "social_link",
];

/** Kinds that are counted but never acted on. */
export const SUSPECT_KINDS: FindingKind[] = ["phone_suspect", "handle_suspect"];

/**
 * The one place that decides whether an event is worth a protection's attention.
 * Contact details and social links belong to the contact scope, every other link
 * kind to the links scope, so one message is not reported twice.
 */
export function judgeEvent(
  event: EventWithMixins,
  ctx: JudgeContext
): Judgement | null {
  const sender = event.sourceEvent.sender;
  if (
    sender === ctx.selfUserID ||
    ctx.exemptUsers.includes(sender) ||
    event.eventType !== "m.room.message"
  ) {
    return null;
  }
  const result = detect(
    extractTexts(event),
    ctx.settings,
    ctx.feeds,
    ctx.hooks
  );
  if (result.failed) {
    ctx.onFailure?.();
    return null;
  }
  const relevant = result.findings.filter(
    (f) => CONTACT_KINDS.includes(f.kind) === (ctx.scope === "contact")
  );
  if (relevant.length === 0) {
    return null;
  }
  return {
    kinds: relevant.map((f) => f.kind),
    fields: [...new Set(relevant.map((f) => f.field))],
    masked: result.masked,
    edited: relevant.some(
      (f) => f.field === "new_body" || f.field === "new_formatted_body"
    ),
  };
}
