// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { Kit } from "./types";

export type { Kit } from "./types";

/**
 * Builds the shadow copy that detection runs on, with an index map back to the
 * original text. `map[i]` is the code-point index in the original of shadow
 * code point `i`; the extra final entry is the original length, so a shadow
 * span [a, b) is the original span [map[a], map[b - 1] + 1).
 *
 * Order (spec 261204-AS-CT01): NFKC, delete zero-width, fold other-script
 * digits with the table in rules.json, lowercase. NFKC is applied one code
 * point at a time so a one-to-many expansion maps every output unit to the
 * same original index.
 */
export function normalise(
  text: string,
  kit: Kit
): { shadow: string; map: number[] } {
  const original = Array.from(text);
  const out: string[] = [];
  const map: number[] = [];
  original.forEach((char, i) => {
    for (const cp of char.normalize("NFKC")) {
      const code = cp.codePointAt(0) ?? 0;
      if (isZeroWidth(code, kit)) {
        continue;
      }
      // Lowercasing can itself expand (U+0130): each output code point keeps the same index.
      for (const lowered of foldDigit(code, kit) ?? cp.toLowerCase()) {
        out.push(lowered);
        map.push(i);
      }
    }
  });
  map.push(original.length);
  return { shadow: out.join(""), map };
}

function isZeroWidth(code: number, kit: Kit): boolean {
  return kit.zero_width_codepoints.some(
    (range) => code >= (range[0] ?? 0) && code <= (range[1] ?? -1)
  );
}

function foldDigit(code: number, kit: Kit): string | undefined {
  for (const zero of kit.digit_zero_codepoints) {
    if (code >= zero && code <= zero + 9) {
      return String(code - zero);
    }
  }
  return undefined;
}
