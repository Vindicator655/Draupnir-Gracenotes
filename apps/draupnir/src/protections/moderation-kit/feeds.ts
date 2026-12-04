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
  private modified: number | null = null;
  private loadedAt = 0;

  constructor(private readonly filePath: string) {
    this.refresh();
  }

  /** Reloads when the file's modification time changed (or the file went away). */
  public refresh(): void {
    let mtime: number | null;
    try {
      mtime = fs.statSync(this.filePath).mtimeMs;
    } catch {
      mtime = null;
    }
    if (mtime === this.modified && this.loadedAt !== 0) {
      return;
    }
    this.modified = mtime;
    this.loadedAt = Date.now();
    this.hosts = new Set();
    this.urls = new Set();
    if (mtime === null) {
      return;
    }
    try {
      for (const raw of fs.readFileSync(this.filePath, "utf8").split("\n")) {
        const line = raw.trim().toLowerCase();
        if (line === "" || line.startsWith("#")) {
          continue;
        }
        (line.includes("/") ? this.urls : this.hosts).add(line);
      }
    } catch {
      this.hosts = new Set();
      this.urls = new Set();
    }
  }

  public hasHost(host: string): boolean {
    return this.hosts.has(host.toLowerCase());
  }

  public hasUrl(url: string): boolean {
    return this.urls.has(url.toLowerCase());
  }

  public ageHours(): number {
    return this.modified === null
      ? Infinity
      : (Date.now() - this.modified) / 3_600_000;
  }
}
