// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import expect from "expect";

const APP = path.join(__dirname, "../../..");
const REPO = path.join(APP, "../..");
const PROTECTIONS = path.join(APP, "src/protections");

const GRACENOTES_HEADER = [
  "// Copyright 2026 Gracenotes",
  "//",
  "// SPDX-License-Identifier: Apache-2.0",
];

function newSourceFiles(): string[] {
  const files: string[] = [];
  for (const dir of ["moderation", "moderation-kit"]) {
    for (const name of fs.readdirSync(path.join(PROTECTIONS, dir))) {
      if (name.endsWith(".ts")) {
        files.push(path.join(PROTECTIONS, dir, name));
      }
    }
  }
  files.push(
    path.join(PROTECTIONS, "ContactInfoRedaction.ts"),
    path.join(PROTECTIONS, "LinkScanProtection.ts")
  );
  return files;
}

describe("ModerationLicenceHeadersTest", function () {
  it("every new .ts file under src/protections/moderation, src/protections/moderation-kit and the two protections starts with the Gracenotes SPDX block", function () {
    const files = newSourceFiles();
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const head = fs.readFileSync(file, "utf8").split("\n").slice(0, 3);
      expect([file, head]).toEqual([file, GRACENOTES_HEADER]);
    }
  });
  it("DraupnirProtectionsIndex.ts carries the modification note and still carries its upstream copyright lines", function () {
    const text = fs.readFileSync(
      path.join(PROTECTIONS, "DraupnirProtectionsIndex.ts"),
      "utf8"
    );
    expect(text).toContain("// Copyright 2024 Gnuxie <Gnuxie@protonmail.com>");
    expect(text).toContain("// SPDX-License-Identifier: Apache-2.0");
    expect(text).toContain(
      "// Modified by Gracenotes, 2026-12-04: registers ContactInfoRedaction and LinkScanProtection."
    );
  });
  it("NOTICE still holds the Mjolnir line and the added Gracenotes line", function () {
    const text = fs.readFileSync(path.join(REPO, "NOTICE"), "utf8");
    expect(text).toContain("- mjolnir https://github.com/matrix-org/mjolnir");
    expect(text).toContain(
      "This fork adds the Gracenotes moderation protections (ContactInfoRedaction and LinkScanProtection) and a shared detection kit; they are original Gracenotes work under Apache-2.0."
    );
  });
  it("the vendored kit files carry a licence sidecar", function () {
    for (const name of ["rules.json", "vectors.json", "KIT_VERSION"]) {
      const sidecar = path.join(
        PROTECTIONS,
        "moderation-kit",
        `${name}.license`
      );
      const text = fs.readFileSync(sidecar, "utf8");
      expect(text).toContain("SPDX-FileCopyrightText: 2026 Gracenotes");
      expect(text).toContain("SPDX-License-Identifier: Apache-2.0");
    }
  });
  it("only the allowed upstream files differ from d547d6d", function (this: Mocha.Context) {
    let changed: string[];
    try {
      changed = execFileSync(
        "git",
        ["diff", "--name-only", "--diff-filter=M", "d547d6d"],
        { cwd: REPO, encoding: "utf8" }
      )
        .split("\n")
        .filter((l) => l !== "");
    } catch {
      this.skip();
    }
    const allowed = [
      "NOTICE",
      "apps/draupnir/src/protections/DraupnirProtectionsIndex.ts",
      ".prettierignore",
      "apps/draupnir/tsconfig.json",
    ];
    expect(changed.filter((f) => !allowed.includes(f))).toEqual([]);
  });
});
