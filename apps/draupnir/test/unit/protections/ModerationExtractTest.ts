// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import {
  DefaultMixinExtractor,
  EventWithMixins,
  RoomEvent,
} from "@the-draupnir-project/matrix-protection-suite";
import {
  anchorsOf,
  buildExtracted,
  extractTexts,
  imagesOf,
  parseFormatted,
} from "../../../src/protections/moderation-kit/extract";

function messageEvent(content: Record<string, unknown>): EventWithMixins {
  return DefaultMixinExtractor.parseEvent({
    content,
    type: "m.room.message",
    sender: "@a:example.org",
    room_id: "!room:example.org",
    event_id: "$event",
  } as unknown as RoomEvent);
}

describe("ModerationExtractTest", function () {
  it("reads body, formatted_body, m.new_content body and formatted body", function () {
    const e = extractTexts(
      messageEvent({
        body: "* b",
        formatted_body: "<b>f</b>",
        format: "org.matrix.custom.html",
        "m.new_content": {
          body: "nb",
          formatted_body: "<i>nf</i>",
          format: "org.matrix.custom.html",
        },
      })
    );
    expect(e.fields).toEqual({
      body: "* b",
      formatted_body: "<b>f</b>",
      new_body: "nb",
      new_formatted_body: "<i>nf</i>",
    });
  });
  it("an edit with a clean top-level body and a number in m.new_content is extracted as new_body", function () {
    const e = extractTexts(
      messageEvent({ body: "see edit", "m.new_content": { body: "call 1" } })
    );
    expect(e.fields.new_body).toBe("call 1");
  });
  it("caption: with filename present and different, body is read as a caption; with the same value body is not read twice", function () {
    const caption = buildExtracted({ body: "ring 1", filename: "photo.jpg" });
    expect(caption.skip).toEqual([]);
    const same = buildExtracted({ body: "a.jpg", filename: "a.jpg" });
    expect(same.skip).toEqual(["body"]);
  });
  it("filename is its own field", function () {
    const e = extractTexts(
      messageEvent({
        body: "caption",
        filename: "a.jpg",
        file: { url: "mxc://x/y" },
        msgtype: "m.image",
      })
    );
    expect(e.fields.filename).toBe("a.jpg");
    expect(e.fields.body).toBe("caption");
    expect(e.skip).toEqual([]);
  });
  it("a hidden href is extracted with its visible text and element offsets (47 code points for the plan sample)", function () {
    const html = '<a href="https://evil.example/x">click here</a>';
    expect(anchorsOf(html)).toEqual([
      {
        href: "https://evil.example/x",
        text: "click here",
        start: 0,
        end: 47,
        ambiguous: false,
      },
    ]);
  });
  it("offsets are code points, not UTF-16 units", function () {
    const html = '😀<a href="https://evil.example/x">go</a>';
    const [anchor] = anchorsOf(html);
    expect(anchor?.start).toBe(1);
    expect(anchor?.end).toBe(Array.from(html).length);
  });
  it("uppercase tags, an entity-encoded href and a nested anchor each give the right anchors", function () {
    expect(anchorsOf('<A HREF="https://evil.example/x">c</A>')).toHaveLength(1);
    expect(
      anchorsOf('<a href="https://e.example/x?a=1&amp;b=2">g</a>')[0]?.href
    ).toBe("https://e.example/x?a=1&b=2");
    expect(
      anchorsOf('<a href="https://e.example/x"><b>c</b></a>')[0]?.text
    ).toBe("c");
  });
  it("an img with an https source is returned, an mxc source is not", function () {
    expect(imagesOf('<img src="https://evil.example/p.png">')).toEqual([
      {
        src: "https://evil.example/p.png",
        start: 0,
        end: 38,
        ambiguous: false,
      },
    ]);
    expect(imagesOf('<img src="mxc://x/y">')).toEqual([]);
  });
  it("a formatted_body that is not HTML gives no anchors and no exception", function () {
    expect(anchorsOf("just text, 1 < 2 & more")).toEqual([]);
    expect(parseFormatted("<<<>>>").anchors).toEqual([]);
  });
  it("an erroneous mixin is skipped", function () {
    const e = extractTexts(messageEvent({ body: 5, formatted_body: 7 }));
    expect(e.fields).toEqual({});
  });
  it("a 2 MB body is truncated to 64 KB before parsing and the result says truncated", function () {
    const e = buildExtracted({ body: "a".repeat(2_000_000) });
    expect(e.fields.body?.length).toBe(65536);
    expect(e.truncated).toBe(true);
  });
  it("only m.room.message events are read", function () {
    const reaction = DefaultMixinExtractor.parseEvent({
      content: { body: "call 9876543210" },
      type: "m.reaction",
      sender: "@a:example.org",
      room_id: "!room:example.org",
      event_id: "$e",
    } as unknown as RoomEvent);
    expect(extractTexts(reaction).fields).toEqual({});
  });
});
