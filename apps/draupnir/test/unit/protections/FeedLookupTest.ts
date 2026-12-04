// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import expect from "expect";
import { FileFeedLookup } from "../../../src/protections/moderation-kit/feeds";

function tmp(content: string): string {
  const file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "feed-")),
    "feed.txt"
  );
  fs.writeFileSync(file, content);
  return file;
}

describe("FeedLookupTest", function () {
  it("loads hosts and urls, lowercases, ignores blank lines and # comments", function () {
    const feed = new FileFeedLookup(
      tmp("# comment\n\nBad.Example\nhttps://Zoom.us/j/EVIL\n  other.test  \n")
    );
    expect(feed.hasHost("bad.example")).toBe(true);
    expect(feed.hasHost("other.test")).toBe(true);
    expect(feed.hasUrl("https://zoom.us/j/evil")).toBe(true);
    expect(feed.hasHost("zoom.us")).toBe(false);
    expect(feed.hasHost("# comment")).toBe(false);
    expect(feed.ageHours()).toBeLessThan(1);
  });
  it("reloads when the mtime changes", function () {
    const file = tmp("a.example\n");
    const feed = new FileFeedLookup(file);
    expect(feed.hasHost("b.example")).toBe(false);
    fs.writeFileSync(file, "a.example\nb.example\n");
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(file, later, later);
    feed.refresh();
    expect(feed.hasHost("b.example")).toBe(true);
  });
  it("a missing file gives an empty lookup and ageHours Infinity", function () {
    const feed = new FileFeedLookup("/nonexistent/feed.txt");
    expect(feed.hasHost("a.example")).toBe(false);
    expect(feed.ageHours()).toBe(Infinity);
  });
  it("a 5 MB fixture loads under 2 seconds and under 50 MB of heap growth", function () {
    const lines: string[] = [];
    let size = 0;
    for (let i = 0; size < 5 * 1024 * 1024; i++) {
      const line = `host-${i}.example-malware.test`;
      lines.push(line);
      size += line.length + 1;
    }
    const file = tmp(lines.join("\n"));
    const before = process.memoryUsage().heapUsed;
    const started = Date.now();
    const feed = new FileFeedLookup(file);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(
      50 * 1024 * 1024
    );
    expect(feed.hasHost("host-10.example-malware.test")).toBe(true);
  });
});
