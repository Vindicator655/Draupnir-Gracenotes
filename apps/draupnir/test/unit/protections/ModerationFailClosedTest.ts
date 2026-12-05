// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import {
  DefaultMixinExtractor,
  EventWithMixins,
  RoomEvent,
} from "@the-draupnir-project/matrix-protection-suite";
import { detect } from "../../../src/protections/moderation-kit";
import {
  buildExtracted,
  extractTexts,
  parseFormatted,
} from "../../../src/protections/moderation-kit/extract";
import { judgeUrl } from "../../../src/protections/moderation-kit/links";
import { kit } from "../../../src/protections/moderation-kit/kit";
import { DEFAULT_DETECT_SETTINGS } from "../../../src/protections/moderation-kit/types";

const ctx = {
  allowHosts: ["allowed.example"],
  blockHosts: [] as string[],
  policy: "allowlist" as const,
  blockShorteners: true,
  feeds: null,
};
const settings = {
  ...DEFAULT_DETECT_SETTINGS,
  allowHosts: ["allowed.example"],
};

function messageEvent(content: Record<string, unknown>): EventWithMixins {
  return DefaultMixinExtractor.parseEvent({
    content,
    type: "m.room.message",
    sender: "@a:example.org",
    room_id: "!room:example.org",
    event_id: "$event",
  } as unknown as RoomEvent);
}

describe("ModerationFailClosedTest", function () {
  describe("1. body equal to filename (NEEDS_DECISION, not fixed)", function () {
    // The shared vector t-caption-filename pins masked.body to the UNMASKED
    // text when body equals filename ("reported once, as the filename"). Masking
    // it would contradict the kit's recorded semantics, so this is held for the
    // owner. The handler's final-string judge still stops a repost of it.
    it.skip("the masked body should be the masked filename", function () {
      const name = "call 9876543210.jpg";
      const r = detect(
        buildExtracted({ body: name, filename: name }),
        settings
      );
      expect(r.masked.body).toBe(r.masked.filename);
    });
  });
  describe("1b. new_body equal to new_filename is never raw in the masked output", function () {
    it("masked.new_body is the masked new_filename, for a number and for a link", function () {
      for (const name of [
        "call 9876543210.jpg",
        "see https://evil.example/x",
      ]) {
        const r = detect(
          buildExtracted({ new_body: name, new_filename: name }),
          settings
        );
        expect(r.masked.new_filename).not.toBe(name);
        expect(r.masked.new_body).toBe(r.masked.new_filename);
      }
    });
  });
  describe("2. odd characters in the authority are a blocked host form", function () {
    for (const url of [
      "https://allowed.example\\@evil.example/",
      "https://allowed.example%2f@evil.example/",
      "https://allowed.example%00.evil.example/",
      "https://allowed.example\t.evil.example/",
      "https://allowed.example\u0001.evil.example/",
      "https://allowed.example .evil.example/",
      "https://allowed_example/",
    ]) {
      it(`blocks ${JSON.stringify(url)}`, function () {
        expect(judgeUrl(url, undefined, kit, ctx)).toBe("block_host_form");
      });
    }
    it("an ordinary allowed host still passes", function () {
      expect(judgeUrl("https://allowed.example/x", undefined, kit, ctx)).toBe(
        "allow"
      );
    });
  });
  describe("2b. visible text that fails to parse is a mismatch, not a pass", function () {
    it("a visible URL with a backslash before the userinfo marker, against a different href", function () {
      expect(
        judgeUrl(
          "https://allowed.example/x",
          "https://allowed.example\\@evil.example/",
          kit,
          ctx
        )
      ).toBe("block_mismatch");
    });
    it("unparsable visible text, against an allowed href", function () {
      expect(
        judgeUrl("https://allowed.example/x", "http://[::1", kit, ctx)
      ).toBe("block_mismatch");
    });
    it("a backslash ends the authority (browser reading) and is still blocked as a host form", function () {
      expect(
        judgeUrl("https://allowed.example\\path", undefined, kit, ctx)
      ).toBe("block_host_form");
    });
    it("visible text with no link in it is still not a mismatch", function () {
      expect(
        judgeUrl("https://allowed.example/x", "click here", kit, ctx)
      ).toBe("allow");
    });
  });
  describe("3. duplicate href or src", function () {
    it("repeated href with different values is a finding", function () {
      const html =
        '<a href="https://allowed.example/" href="https://evil.example/">x</a>';
      const r = detect(
        buildExtracted({ body: "x", formatted_body: html }),
        settings
      );
      expect(r.kinds).toContain("host_form");
    });
    it("repeated src with different values on an image is a finding", function () {
      const html =
        '<img src="https://allowed.example/a.png" SRC="https://evil.example/a.png">';
      const r = detect(
        buildExtracted({ body: "x", formatted_body: html }),
        settings
      );
      expect(r.kinds).toContain("host_form");
    });
    it("an mxc first src with a repeated different src is a finding too", function () {
      const html = '<img src="mxc://x/y" src="https://evil.example/p.png">';
      const r = detect(
        buildExtracted({ body: "x", formatted_body: html }),
        settings
      );
      expect(r.kinds).toContain("host_form");
    });
    it("a plain mxc src is still ignored", function () {
      const r = detect(
        buildExtracted({ body: "x", formatted_body: '<img src="mxc://x/y">' }),
        settings
      );
      expect(r.kinds).toEqual([]);
    });
    it("repeated with the same value is read once and judged normally", function () {
      const html =
        '<a href="https://allowed.example/" href="https://allowed.example/">x</a>';
      expect(parseFormatted(html).anchors).toHaveLength(1);
      const r = detect(
        buildExtracted({ body: "x", formatted_body: html }),
        settings
      );
      expect(r.kinds).toEqual([]);
    });
    it("the first occurrence is the one judged", function () {
      const html =
        '<a href="https://evil.example/" href="https://allowed.example/">x</a>';
      const r = detect(
        buildExtracted({ body: "x", formatted_body: html }),
        settings
      );
      expect(r.kinds.length).toBeGreaterThan(0);
    });
  });
  describe("4. m.new_content.filename and plain-url media filename", function () {
    it("a top-level filename on plain url media is extracted and scanned", function () {
      const e = extractTexts(
        messageEvent({
          msgtype: "m.image",
          body: "photo",
          filename: "call 9876543210.jpg",
          url: "mxc://x/y",
        })
      );
      expect(e.fields.filename).toBe("call 9876543210.jpg");
      expect(detect(e, settings).kinds).toContain("phone");
    });
    it("is extracted, scanned and masked", function () {
      const e = extractTexts(
        messageEvent({
          msgtype: "m.file",
          body: "* x",
          "m.new_content": {
            msgtype: "m.file",
            body: "caption",
            filename: "call 9876543210.jpg",
          },
          "m.relates_to": { rel_type: "m.replace", event_id: "$o" },
        })
      );
      expect(e.fields.new_filename).toBe("call 9876543210.jpg");
      const r = detect(e, settings);
      expect(r.masked.new_filename).not.toContain("9876543210");
      expect(r.kinds).toContain("phone");
    });
  });
  describe("H2. overlapping spans never leave digits visible", function () {
    it("a link and a phone that partly overlap are masked as one range", function () {
      const r = detect(
        buildExtracted({ body: "wa.me/+91 98765 43210 ok" }),
        settings
      );
      expect(r.masked.body).not.toMatch(/\d/);
      expect(r.masked.body).toContain("ok");
    });
    it("if the masked text is still detected, the whole field is masked", function () {
      const r = detect(buildExtracted({ body: "call 9876543210 now" }), {
        ...settings,
        contactPlaceholder: "call 9876543210",
      });
      expect(r.masked.body).toBe("call 9876543210");
    });
  });
});
