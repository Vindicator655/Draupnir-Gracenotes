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
  Task,
  allocateProtection,
  describeProtection,
} from "@the-draupnir-project/matrix-protection-suite";
import { MatrixRoomID } from "@the-draupnir-project/matrix-basic-types";
import { Draupnir } from "../Draupnir";
import { ModerationModeSchema } from "./ContactInfoRedaction";
import { FeedLookup } from "./moderation-kit";
import { FileFeedLookup } from "./moderation-kit/feeds";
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

export const LinkScanProtectionSettings = Type.Object(
  {
    mode: ModerationModeSchema,
    policy: Type.Union(
      [Type.Literal("allowlist"), Type.Literal("blocklist_only")],
      {
        default: "allowlist",
        description:
          "allowlist reports every link that is not on the school's list; blocklist_only reports only social, shortened and listed links.",
      }
    ),
    allowHosts: Type.Array(Type.String(), { default: [] }),
    blockHosts: Type.Array(Type.String(), { default: [] }),
    blockShorteners: Type.Boolean({ default: true }),
    feedsEnabled: Type.Boolean({
      default: false,
      description:
        "Use a local list of known bad links. Off until the list terms are read.",
    }),
    feedFilePath: Type.String({ default: "" }),
    feedMaxAgeHours: Type.Integer({ default: 48 }),
    warningText: Type.String({ default: DEFAULT_WARNING_TEXT }),
    exemptUsers: Type.Array(Type.String(), { default: [] }),
  },
  { title: "LinkScanProtectionSettings" }
);

export type LinkScanProtectionSettings = EDStatic<
  typeof LinkScanProtectionSettings
>;

export type LinkScanProtectionCapabilities = {
  eventConsequences: EventConsequences;
};

export type LinkScanProtectionDescription = ProtectionDescription<
  Draupnir,
  typeof LinkScanProtectionSettings,
  LinkScanProtectionCapabilities
>;

type FeedHandle = FeedLookup & { refresh(): void };

/**
 * Finds links that are not on the school's list. Report-only by default. Social
 * links are contact details and belong to ContactInfoRedaction.
 */
export class LinkScanProtection
  extends AbstractProtection<LinkScanProtectionDescription>
  implements Protection<LinkScanProtectionDescription>
{
  private readonly handler: ModerationHandler;
  private feed: FeedHandle | null = null;
  private readonly told = new Set<string>();

  constructor(
    description: LinkScanProtectionDescription,
    lifetime: OwnLifetime<Protection<LinkScanProtectionDescription>>,
    capabilities: LinkScanProtectionCapabilities,
    protectedRoomsSet: ProtectedRoomsSet,
    private readonly settings: LinkScanProtectionSettings,
    private readonly runtime: Omit<
      ModerationRuntime,
      "protection" | "scope" | "selfUserID" | "eventConsequences" | "feeds"
    > & { openFeed?: ((file: string) => FeedHandle) | undefined }
  ) {
    super(description, lifetime, capabilities, protectedRoomsSet, {});
    this.handler = new ModerationHandler(
      {
        ...settings,
        detectPhones: false,
        detectHandles: false,
        detectSocialLinks: true,
        detectEmails: false,
        spelledDigits: false,
        strictNumbers: false,
      },
      {
        ...runtime,
        protection: "LinkScanProtection",
        scope: "links",
        selfUserID: protectedRoomsSet.userID,
        eventConsequences: capabilities.eventConsequences,
        feeds: () => this.currentFeed(),
      }
    );
  }

  private tellOnce(key: string, message: string): void {
    if (!this.told.has(key)) {
      this.told.add(key);
      this.runtime.log.error(message);
    }
  }

  /** The feed lookup, or null when feeds are off, missing or out of date. */
  private currentFeed(): FeedLookup | null {
    if (!this.settings.feedsEnabled) {
      this.tellOnce("off", "Link lists are not in use");
      return null;
    }
    this.feed ??= (this.runtime.openFeed ?? ((f) => new FileFeedLookup(f)))(
      this.settings.feedFilePath
    );
    this.feed.refresh();
    if (this.feed.ageHours() > this.settings.feedMaxAgeHours) {
      this.tellOnce("stale", "The link list is out of date and was ignored");
      return null;
    }
    return this.feed;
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
  LinkScanProtectionCapabilities,
  Draupnir,
  typeof LinkScanProtectionSettings
>({
  name: "LinkScanProtection",
  description:
    "Finds links that are not on the school's list. It only reports until it is told to remove them.",
  capabilityInterfaces: {
    eventConsequences: "EventConsequences",
  },
  defaultCapabilities: {
    eventConsequences: "StandardEventConsequences",
  },
  configSchema: LinkScanProtectionSettings,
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
    return allocateProtection(
      lifetime,
      new LinkScanProtection(
        description,
        lifetime,
        capabilitySet,
        protectedRoomsSet,
        settings,
        {
          isNoop: () => draupnir.config.noop,
          roomMessageSender: draupnir.clientPlatform.toRoomMessageSender(),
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
