// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

const LIMIT = 1000;

/**
 * A bounded set of event ids (oldest dropped). If both protections want to
 * redact one event, the second `claim` is refused so the sender gets one warning.
 */
export class HandledEvents {
  private readonly ids = new Set<string>();

  public get size(): number {
    return this.ids.size;
  }

  /** Gives a claim back (the redaction failed) so a retry is possible. */
  public release(eventID: string): void {
    this.ids.delete(eventID);
  }

  public claim(eventID: string): boolean {
    if (this.ids.has(eventID)) {
      return false;
    }
    this.ids.add(eventID);
    if (this.ids.size > LIMIT) {
      const oldest = this.ids.values().next().value;
      if (oldest !== undefined) {
        this.ids.delete(oldest);
      }
    }
    return true;
  }
}
