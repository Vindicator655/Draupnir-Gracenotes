// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { JSDOM } from "jsdom";
import {
  EventWithMixins,
  NewContentMixinDescription,
  RoomMessageBodyMixinDescription,
  RoomMessageFileMixinDescription,
  RoomMessageFormattedBodyMixinDescription,
} from "@the-draupnir-project/matrix-protection-suite";
import { Field } from "./types";

export const MAX_FIELD_LENGTH = 64 * 1024;
export const MAX_TOTAL_LENGTH = 256 * 1024;
export const MAX_TAGS = 1000;

export type Extracted = {
  fields: Partial<Record<Field, string>>;
  /** Fields that are present but must not be scanned (the same text as another field). */
  skip: Field[];
  truncated: boolean;
};

export type Anchor = { href: string; text: string; start: number; end: number };
export type Img = { src: string; start: number; end: number };

const ORDER: Field[] = [
  "body",
  "formatted_body",
  "new_body",
  "new_formatted_body",
  "filename",
];

/**
 * Caps the sizes (64 KB a field, 256 KB in all) and applies the caption rule:
 * `body` is scanned as a caption only when `filename` is present and differs.
 */
export function buildExtracted(
  input: Partial<Record<Field, string | undefined>>
): Extracted {
  const fields: Partial<Record<Field, string>> = {};
  let budget = MAX_TOTAL_LENGTH;
  let truncated = false;
  for (const field of ORDER) {
    const text = input[field];
    if (text === undefined) {
      continue;
    }
    let kept = text.slice(0, Math.min(MAX_FIELD_LENGTH, budget));
    if (/[\ud800-\udbff]$/.test(kept) && kept.length < text.length) {
      kept = kept.slice(0, -1);
    }
    truncated = truncated || kept.length < text.length;
    budget -= kept.length;
    fields[field] = kept;
  }
  const skip: Field[] =
    fields.filename !== undefined && fields.body === fields.filename
      ? ["body"]
      : [];
  return { fields, skip, truncated };
}

/** Reads only m.room.message events, skipping any erroneous mixin. */
export function extractTexts(event: EventWithMixins): Extracted {
  if (event.eventType !== "m.room.message") {
    return { fields: {}, skip: [], truncated: false };
  }
  const input: Partial<Record<Field, string>> = {};
  const body = event.findMixin(RoomMessageBodyMixinDescription);
  if (body !== undefined && !body.isErroneous) {
    input.body = body.body;
  }
  const formatted = event.findMixin(RoomMessageFormattedBodyMixinDescription);
  if (formatted !== undefined && !formatted.isErroneous) {
    input.formatted_body = formatted.formatted_body;
  }
  const edit = event.findMixin(NewContentMixinDescription);
  if (edit !== undefined && !edit.isErroneous) {
    const newBody = edit.findMixin(RoomMessageBodyMixinDescription);
    if (newBody !== undefined && !newBody.isErroneous) {
      input.new_body = newBody.body;
    }
    const newFormatted = edit.findMixin(
      RoomMessageFormattedBodyMixinDescription
    );
    if (newFormatted !== undefined && !newFormatted.isErroneous) {
      input.new_formatted_body = newFormatted.formatted_body;
    }
  }
  const file = event.findMixin(RoomMessageFileMixinDescription);
  if (file !== undefined && !file.isErroneous) {
    input.filename = file.filename;
  }
  return buildExtracted(input);
}

/**
 * Anchors and images in a formatted body, with element offsets in code points of
 * the source. A parse failure gives nothing and sets `parseFailed` (counted,
 * never thrown). jsdom runs no scripts and fetches nothing here.
 */
export function parseFormatted(html: string): {
  anchors: Anchor[];
  images: Img[];
  parseFailed: boolean;
} {
  const result = {
    anchors: [] as Anchor[],
    images: [] as Img[],
    parseFailed: false,
  };
  if (!/<\s*(?:a|img)\b/i.test(html)) {
    return result;
  }
  // jsdom takes seconds on thousands of nested tags (measured 16 s for 10,000),
  // which would stall the bot's event loop: refuse and count it instead.
  if (html.split("<").length - 1 > MAX_TAGS) {
    return { anchors: [], images: [], parseFailed: true };
  }
  try {
    const dom = new JSDOM(html, { includeNodeLocations: true });
    const toCodePoint = codePointTable(html);
    const bounds = (el: Element): { start: number; end: number } | null => {
      const loc = dom.nodeLocation(el) as {
        startOffset: number;
        endOffset: number;
      } | null;
      return loc === null
        ? null
        : {
            start: toCodePoint[loc.startOffset] ?? 0,
            end: toCodePoint[loc.endOffset] ?? 0,
          };
    };
    for (const el of Array.from(
      dom.window.document.querySelectorAll("a[href]")
    )) {
      const at = bounds(el);
      if (at !== null) {
        result.anchors.push({
          href: el.getAttribute("href") ?? "",
          text: el.textContent,
          ...at,
        });
      }
    }
    for (const el of Array.from(
      dom.window.document.querySelectorAll("img[src]")
    )) {
      const src = el.getAttribute("src") ?? "";
      const at = bounds(el);
      if (at !== null && !src.startsWith("mxc:")) {
        result.images.push({ src, ...at });
      }
    }
    dom.window.close();
  } catch {
    return { anchors: [], images: [], parseFailed: true };
  }
  return result;
}

export const anchorsOf = (formattedBody: string): Anchor[] =>
  parseFormatted(formattedBody).anchors;
export const imagesOf = (formattedBody: string): Img[] =>
  parseFormatted(formattedBody).images;

function codePointTable(text: string): number[] {
  const table: number[] = [];
  let k = 0;
  for (const ch of text) {
    for (let unit = 0; unit < ch.length; unit++) {
      table.push(k);
    }
    k++;
  }
  table.push(k);
  return table;
}
