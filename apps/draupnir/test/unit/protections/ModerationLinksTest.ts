// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import {
  findLinksInText,
  judgeUrl,
} from "../../../src/protections/moderation-kit/links";
import { normalise } from "../../../src/protections/moderation-kit/normalise";
import { kit } from "../../../src/protections/moderation-kit/kit";
import { FeedLookup } from "../../../src/protections/moderation-kit/types";
import { loadVectors } from "./moderation-kit-fixtures";

const vectors = loadVectors();
const feed: FeedLookup = {
  hasHost: (h) => vectors.feed_fixture.hosts.includes(h),
  hasUrl: (u) => vectors.feed_fixture.urls.includes(u),
  ageHours: () => 1,
};
const ctx = {
  allowHosts: [] as string[],
  blockHosts: [] as string[],
  policy: "allowlist" as "allowlist" | "blocklist_only",
  blockShorteners: true,
  feeds: feed as FeedLookup | null,
};

function spans(text: string): string[] {
  const { shadow } = normalise(text, kit);
  const chars = Array.from(shadow);
  return findLinksInText(shadow, kit).map((s) =>
    chars.slice(s.start, s.end).join("")
  );
}

describe("ModerationLinksTest", function () {
  for (const linkCase of vectors.link_cases) {
    it(linkCase.id, function () {
      expect(judgeUrl(linkCase.url, linkCase.visible_text, kit, ctx)).toBe(
        linkCase.expect
      );
    });
  }
  it("a feed hit on an allow-listed host blocks (feeds before the allow-list)", function () {
    const listed: FeedLookup = { ...feed, hasHost: (h) => h === "zoom.us" };
    expect(
      judgeUrl("https://zoom.us/j/1", undefined, kit, { ...ctx, feeds: listed })
    ).toBe("block_feed");
  });
  it("a stale feed is not consulted when ctx.feeds is null", function () {
    expect(
      judgeUrl("https://bad.example/x", undefined, kit, { ...ctx, feeds: null })
    ).toBe("block_unknown");
  });
  it("blocklist_only allows an unknown host but still blocks social, shortener and feed", function () {
    const c = { ...ctx, policy: "blocklist_only" as const };
    expect(judgeUrl("https://example.org/p", undefined, kit, c)).toBe("allow");
    expect(judgeUrl("https://wa.me/1", undefined, kit, c)).toBe("block_social");
    expect(judgeUrl("https://bit.ly/x", undefined, kit, c)).toBe(
      "block_shortener"
    );
    expect(judgeUrl("https://bad.example/", undefined, kit, c)).toBe(
      "block_feed"
    );
  });
  it("allowHosts and blockHosts settings add to the kit lists and a blockHost beats an allowHost", function () {
    const c = { ...ctx, allowHosts: ["example.org"] };
    expect(judgeUrl("https://sub.example.org/", undefined, kit, c)).toBe(
      "allow"
    );
    const both = { ...c, blockHosts: ["example.org"] };
    expect(judgeUrl("https://example.org/", undefined, kit, both)).toBe(
      "block_unknown"
    );
    const zoomBlocked = { ...ctx, blockHosts: ["zoom.us"] };
    expect(judgeUrl("https://zoom.us/j/1", undefined, kit, zoomBlocked)).toBe(
      "block_unknown"
    );
  });
  it("the own-host match is not a substring match: gracenotes-music.com.evil.example and evilgracenotes-music.com are block_unknown", function () {
    for (const url of [
      "https://gracenotes-music.com.evil.example/",
      "https://evilgracenotes-music.com/",
    ]) {
      expect(judgeUrl(url, undefined, kit, ctx)).toBe("block_unknown");
    }
  });
  it("youtube paths: /watch allow, /@name block_social, /results block_unknown", function () {
    expect(judgeUrl("https://youtube.com/watch?v=1", undefined, kit, ctx)).toBe(
      "allow"
    );
    expect(judgeUrl("https://youtube.com/@name", undefined, kit, ctx)).toBe(
      "block_social"
    );
    expect(
      judgeUrl("https://youtube.com/results?q=1", undefined, kit, ctx)
    ).toBe("block_unknown");
  });
  it("bare host detection uses the closed tld list: evil.xyz yes, file.txt no, 3.5 no, e.g. no, class.in is found (documented false positive, pinned) and counted", function () {
    expect(spans("go to evil.xyz now")).toEqual(["evil.xyz"]);
    expect(spans("open file.txt")).toEqual([]);
    expect(spans("about 3.5 hours, e.g. now")).toEqual([]);
    expect(spans("see class.in ok")).toEqual(["class.in"]);
    expect(spans("time.in and ok.me")).toEqual(["time.in", "ok.me"]);
  });
  it("an ellipsis or a full stop at the end of a URL is not part of it", function () {
    expect(spans("see https://example.org/page... ok")).toEqual([
      "https://example.org/page",
    ]);
    expect(spans("see https://example.org/page.")).toEqual([
      "https://example.org/page",
    ]);
  });
  it("a URL in angle brackets or parentheses is found without the bracket", function () {
    expect(spans("<https://example.org/page>")).toEqual([
      "https://example.org/page",
    ]);
    expect(spans("(https://example.org/page)")).toEqual([
      "https://example.org/page",
    ]);
  });
  it("an email domain and a Matrix id are not links", function () {
    expect(spans("mail a@b.com")).toEqual([]);
    expect(spans("join #staff:gracenotes-music.com")).toEqual([]);
  });
  it("www hosts are found with any ending", function () {
    expect(spans("see www.example.zz now")).toEqual(["www.example.zz"]);
  });
  it("trimming a long run of trailing punctuation is linear time", function () {
    for (const tail of [")", ".", ").", "(", "),"]) {
      const text = "see https://example.org/x" + tail.repeat(100_000);
      const started = Date.now();
      const found = spans(text);
      expect(Date.now() - started).toBeLessThan(200);
      expect(found).toHaveLength(1);
    }
  });
});
