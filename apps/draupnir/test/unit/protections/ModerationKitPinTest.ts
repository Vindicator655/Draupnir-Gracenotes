// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import expect from "expect";
import { KIT_DIR } from "./moderation-kit-fixtures";

const FILES = ["rules.json", "vectors.json", "KIT_VERSION"];

describe("ModerationKitPinTest", function () {
  it("KIT_VERSION is the sha256 of rules.json then vectors.json", function () {
    const hash = crypto.createHash("sha256");
    hash.update(fs.readFileSync(path.join(KIT_DIR, "rules.json")));
    hash.update(fs.readFileSync(path.join(KIT_DIR, "vectors.json")));
    const pinned = fs
      .readFileSync(path.join(KIT_DIR, "KIT_VERSION"), "utf8")
      .trim();
    expect(hash.digest("hex")).toBe(pinned);
  });
  it("the vendored files are byte-identical to the canonical ones", function (this: Mocha.Context) {
    const source = process.env.KIT_SRC;
    if (source === undefined || source === "") {
      this.skip();
    }
    for (const file of FILES) {
      const canonical = fs.readFileSync(path.join(source, file));
      const vendored = fs.readFileSync(path.join(KIT_DIR, file));
      expect(vendored.equals(canonical)).toBe(true);
    }
  });
});
