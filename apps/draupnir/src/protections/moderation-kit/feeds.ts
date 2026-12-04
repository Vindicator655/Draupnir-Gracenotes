// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import * as fs from "fs";
import { FeedLookup } from "./types";

/**
 * A local threat feed: a text file with one host or exact URL per line (blank
 * lines and `#` comments ignored), held in memory. There is no downloader and
 * no network call here; whatever refreshes the file is a separate job.
 */
export class FileFeedLookup implements FeedLookup {
  private hosts = new Set<string>();
  private urls = new Set<string>();
  /** The mtime of the last file that was read successfully. */
  private modified: number | null = null;
  /** True after a failed read: the old sets are kept but the feed counts as stale. */
  private failed = false;

  constructor(private readonly filePath: string) {
    this.refresh();
  }

  /**
   * Reloads when the file's modification time changed. A failed read keeps the
   * previous sets, does not move `modified`, and makes `ageHours` Infinity so
   * the caller's stale path runs. The file is opened once and read through that
   * handle, so a file replaced by rename is read whole.
   */
  public refresh(): void {
    try {
      if (this.modified !== null && !this.failed) {
        if (fs.statSync(this.filePath).mtimeMs === this.modified) {
          return;
        }
      }
      const fd = fs.openSync(this.filePath, "r");
      let text: string;
      let mtime: number;
      try {
        mtime = fs.fstatSync(fd).mtimeMs;
        text = fs.readFileSync(fd, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      const hosts = new Set<string>();
      const urls = new Set<string>();
      for (const raw of text.split("\n")) {
        const line = raw.trim().toLowerCase();
        if (line === "" || line.startsWith("#")) {
          continue;
        }
        (line.includes("/") ? urls : hosts).add(line);
      }
      this.hosts = hosts;
      this.urls = urls;
      this.modified = mtime;
      this.failed = false;
    } catch {
      this.failed = true;
    }
  }

  public hasHost(host: string): boolean {
    return this.hosts.has(host.toLowerCase());
  }

  public hasUrl(url: string): boolean {
    return this.urls.has(url.toLowerCase());
  }

  public ageHours(): number {
    return this.modified === null || this.failed
      ? Infinity
      : (Date.now() - this.modified) / 3_600_000;
  }
}
