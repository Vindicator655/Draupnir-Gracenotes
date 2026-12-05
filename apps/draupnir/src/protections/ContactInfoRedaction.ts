// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { Type } from "@sinclair/typebox";
import {
  AbstractProtection,
  ActionResult,
  EDStatic,
  EventConsequences,
  EventWithMixins,
  OwnLifetime,
  ProtectedRoomsSet,
  Protection,
  ProtectionDescription,
  RoomMessageSender,
  Task,
  allocateProtection,
  describeProtection,
} from "@the-draupnir-project/matrix-protection-suite";
import { MatrixRoomID } from "@the-draupnir-project/matrix-basic-types";
import { Draupnir } from "../Draupnir";
import {
  ModerationHandler,
  ModerationRuntime,
} from "./moderation/ModerationHandler";
import { DEFAULT_WARNING_TEXT } from "./moderation/ModerationJudge";
import {
  acquireChatSafety,
  moderationLog,
  moderationSharedFor,
  releaseChatSafety,
} from "./moderation/ModerationShared";
import { ChatSafety } from "./chat-safety/settingsClient";

export const ModerationModeSchema = Type.Union(
  [
    Type.Literal("report"),
    Type.Literal("redact"),
    Type.Literal("redact_and_repost"),
  ],
  {
    default: "report",
    description:
      "report only counts what it finds; redact removes the message; redact_and_repost also posts the cleaned text as the bot.",
  }
);

export const ContactInfoRedactionSettings = Type.Object(
  {
    mode: ModerationModeSchema,
    detectPhones: Type.Boolean({ default: true }),
    detectHandles: Type.Boolean({ default: true }),
    detectSocialLinks: Type.Boolean({ default: true }),
    detectEmails: Type.Boolean({ default: false }),
    spelledDigits: Type.Boolean({ default: true }),
    strictNumbers: Type.Boolean({ default: false }),
    contactPlaceholder: Type.String({ default: "[contact details removed]" }),
    warningText: Type.String({
      description:
        "The notice sent to the person after their message is changed.",
      default: DEFAULT_WARNING_TEXT,
    }),
    exemptUsers: Type.Array(Type.String(), { default: [] }),
  },
  { title: "ContactInfoRedactionSettings" }
);

export type ContactInfoRedactionSettings = EDStatic<
  typeof ContactInfoRedactionSettings
>;

export type ContactInfoRedactionCapabilities = {
  eventConsequences: EventConsequences;
};

export type ContactInfoRedactionDescription = ProtectionDescription<
  Draupnir,
  typeof ContactInfoRedactionSettings,
  ContactInfoRedactionCapabilities
>;

/**
 * Finds phone numbers, social media names and social links. Report-only by
 * default: stock redaction has no no-op switch, so the mode lives here.
 */
export class ContactInfoRedaction
  extends AbstractProtection<ContactInfoRedactionDescription>
  implements Protection<ContactInfoRedactionDescription>
{
  private readonly handler: ModerationHandler;
  constructor(
    description: ContactInfoRedactionDescription,
    lifetime: OwnLifetime<Protection<ContactInfoRedactionDescription>>,
    capabilities: ContactInfoRedactionCapabilities,
    protectedRoomsSet: ProtectedRoomsSet,
    settings: ContactInfoRedactionSettings,
    private readonly runtime: Omit<
      ModerationRuntime,
      "protection" | "scope" | "selfUserID" | "eventConsequences" | "feeds"
    >
  ) {
    super(description, lifetime, capabilities, protectedRoomsSet, {});
    this.handler = new ModerationHandler(
      {
        ...settings,
        allowHosts: [],
        blockHosts: [],
        blockShorteners: true,
        policy: "allowlist",
      },
      {
        ...runtime,
        protection: "ContactInfoRedaction",
        scope: "contact",
        selfUserID: protectedRoomsSet.userID,
        eventConsequences: capabilities.eventConsequences,
        feeds: () => null,
      }
    );
  }

  public handleTimelineEventMixins(
    _room: MatrixRoomID,
    event: EventWithMixins
  ): void {
    if (event.sourceEvent.sender === this.protectedRoomsSet.userID) {
      return;
    }
    void Task(this.handleEvent(event), { log: moderationLog });
  }

  public handleEvent(event: EventWithMixins): Promise<ActionResult<void>> {
    return this.handler.handleEvent(event);
  }

  handleProtectionDisable(): void {
    this.runtime.summary?.stop();
    releaseChatSafety(
      this.runtime.chatSafety instanceof ChatSafety
        ? this.runtime.chatSafety
        : null
    );
  }
}

describeProtection<
  ContactInfoRedactionCapabilities,
  Draupnir,
  typeof ContactInfoRedactionSettings
>({
  name: "ContactInfoRedaction",
  description:
    "Finds phone numbers, social media names and social links in messages. It only reports until it is told to remove them.",
  capabilityInterfaces: {
    eventConsequences: "EventConsequences",
  },
  defaultCapabilities: {
    eventConsequences: "StandardEventConsequences",
  },
  configSchema: ContactInfoRedactionSettings,
  factory: async (
    description,
    lifetime,
    protectedRoomsSet,
    draupnir,
    capabilitySet,
    settings
  ) => {
    const shared = moderationSharedFor(draupnir);
    shared.summary.start();
    acquireChatSafety(shared.chatSafety);
    const sender: RoomMessageSender =
      draupnir.clientPlatform.toRoomMessageSender();
    return allocateProtection(
      lifetime,
      new ContactInfoRedaction(
        description,
        lifetime,
        capabilitySet,
        protectedRoomsSet,
        settings,
        {
          isNoop: () => draupnir.config.noop,
          roomMessageSender: sender,
          hitLog: shared.hitLog,
          handled: shared.handled,
          summary: shared.summary,
          chatSafety: shared.chatSafety ?? undefined,
          log: moderationLog,
        }
      )
    );
  },
});
