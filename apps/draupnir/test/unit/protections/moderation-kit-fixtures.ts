// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as fs from "fs";
import * as path from "path";

export const KIT_DIR = path.join(
  __dirname,
  "../../../src/protections/moderation-kit"
);

export type TextCase = {
  id: string;
  input: {
    body?: string;
    formatted_body?: string;
    filename?: string;
    new_body?: string;
    new_formatted_body?: string;
  };
  expect: {
    findings: { kind: string; start: number; end: number; field?: string }[];
    [masked: string]: unknown;
  };
};

export type LinkCase = {
  id: string;
  url: string;
  visible_text?: string;
  expect: string;
};

export type Vectors = {
  version: number;
  feed_fixture: { hosts: string[]; urls: string[]; age_hours: number };
  text_cases: TextCase[];
  link_cases: LinkCase[];
};

export function loadVectors(): Vectors {
  return JSON.parse(
    fs.readFileSync(path.join(KIT_DIR, "vectors.json"), "utf8")
  ) as Vectors;
}
