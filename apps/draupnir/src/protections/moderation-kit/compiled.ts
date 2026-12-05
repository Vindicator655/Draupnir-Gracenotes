// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { Kit } from "./types";

const URL_REST = "[^\\s<>\"'`]*";

export type Compiled = { links: RegExp[]; triggers: RegExp };

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function build(kit: Kit): Compiled {
  const tlds = kit.tlds.join("|");
  return {
    links: [
      new RegExp(`(?:https?|ftp)://${URL_REST}`, "g"),
      new RegExp(
        `(?<![a-z0-9.@-])www\\.[a-z0-9-]+(?:\\.[a-z0-9-]+)+(?::\\d{1,5})?(?:[/?#]${URL_REST})?`,
        "g"
      ),
      new RegExp(
        `(?<![a-z0-9@._-])(?:[a-z0-9-]+\\.)+(?:${tlds})(?![a-z0-9@-])(?!\\.[a-z0-9])(?::\\d{1,5})?(?:[/?#]${URL_REST})?`,
        "g"
      ),
    ],
    triggers: new RegExp(
      `(?<![a-z0-9])(?:${[...kit.triggers]
        .sort((a, b) => b.length - a.length)
        .map(escapeRegExp)
        .join("|")})(?![a-z0-9])`,
      "g"
    ),
  };
}

// The patterns belong to the kit object they were built from: a WeakMap key is
// freed with it, and a merged kit can never be answered with another kit's
// patterns. Every use goes through matchAll, which works on a copy, so the
// shared "g" flag state is never touched.
const byKit = new WeakMap<Kit, Compiled>();

export function compiledFor(kit: Kit): Compiled {
  let c = byKit.get(kit);
  if (c === undefined) {
    c = build(kit);
    byKit.set(kit, c);
  }
  return c;
}

export const isCompiled = (kit: Kit): boolean => byKit.has(kit);
