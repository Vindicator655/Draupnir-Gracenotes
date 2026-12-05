// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

import expect from "expect";
import { HandledEvents } from "../../../src/protections/moderation/HandledEvents";

describe("HandledEventsTest", function () {
  it("the first claim wins, the second is refused", function () {
    const handled = new HandledEvents();
    expect(handled.claim("$a")).toBe(true);
    expect(handled.claim("$a")).toBe(false);
    expect(handled.claim("$b")).toBe(true);
  });
  it("the set stays at 1000", function () {
    const handled = new HandledEvents();
    for (let i = 0; i < 1500; i++) {
      handled.claim(`$e${i}`);
    }
    expect(handled.size).toBe(1000);
    // the oldest were dropped, the newest remain
    expect(handled.claim("$e1499")).toBe(false);
    expect(handled.claim("$e0")).toBe(true);
  });
});
