// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-base-to-string */
import * as http from "http";
import { AddressInfo } from "net";
import expect from "expect";
import { kit as builtIn } from "../../../src/protections/moderation-kit";
import {
  ChatSafety,
  readChatSafetyEnv,
} from "../../../src/protections/chat-safety/settingsClient";
import { loadVectors } from "./moderation-kit-fixtures";

const SECRET = "s3cret-value-for-tests";
const vectors = loadVectors();
const doc = (
  version: number,
  draupnir = "redact",
  entries: [string, string][] = []
): Record<string, unknown> => ({
  version,
  kitVersion: "x",
  modes: { draupnir, filter: "report" },
  wording: {},
  entries: entries.map(([kind, value]) => ({ kind, value })),
  publishedAt: "2026-12-05T00:00:00.000Z",
});

type Step = {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
  delay?: number;
  /** Write one byte this often, never finishing. */
  trickle?: number;
  /** Send headers and then nothing. */
  stall?: boolean;
};
const ok = (d: Record<string, unknown>, extra: Partial<Step> = {}): Step => ({
  status: 200,
  headers: {
    etag: `"v${String(d["version"])}"`,
    "content-type": "application/json",
  },
  body: JSON.stringify(d),
  ...extra,
});

class Fake {
  script: Step[] = [];
  gets: http.IncomingHttpHeaders[] = [];
  posts: { headers: http.IncomingHttpHeaders; body: any }[] = [];
  reportStatus = 204;
  hits: string[] = [];
  private srv: http.Server;
  constructor() {
    this.srv = http.createServer((req, res) => {
      this.hits.push(`${req.method} ${req.url}`);
      if (req.url === "/elsewhere") {
        res.writeHead(200).end("x");
        return;
      }
      if (req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          this.posts.push({
            headers: req.headers,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
          });
          res.writeHead(this.reportStatus).end();
        });
        return;
      }
      this.gets.push(req.headers);
      const step =
        this.script[Math.min(this.gets.length - 1, this.script.length - 1)];
      if (step === undefined) {
        res.writeHead(500).end();
        return;
      }
      setTimeout(() => {
        res.writeHead(step.status, step.headers);
        if (step.stall) {
          return;
        }
        if (step.trickle !== undefined) {
          const t = setInterval(() => {
            if (!res.write("x")) {
              clearInterval(t);
            }
          }, step.trickle);
          res.on("close", () => {
            clearInterval(t);
          });
          return;
        }
        res.end(step.body);
      }, step.delay ?? 0);
    });
  }
  async start(): Promise<void> {
    await new Promise<void>((r) => this.srv.listen(0, "127.0.0.1", r));
  }
  get url(): string {
    return `http://127.0.0.1:${(this.srv.address() as AddressInfo).port}`;
  }
  async close(): Promise<void> {
    this.srv.closeAllConnections();
    await new Promise<void>((r) =>
      this.srv.close(() => {
        r();
      })
    );
  }
}

describe("ChatSafetySettingsClientTest", function () {
  let fake: Fake;
  let logs: string[];
  const make = (
    deploy: "off" | "report" | "redact" = "redact",
    opts: Partial<ConstructorParameters<typeof ChatSafety>[3]> = {}
  ): ChatSafety =>
    new ChatSafety(
      { url: fake.url, secret: SECRET, deployMode: deploy },
      builtIn,
      vectors,
      { log: (m) => logs.push(m), socketMs: 300, totalMs: 1000, ...opts }
    );
  beforeEach(async function () {
    fake = new Fake();
    logs = [];
    await fake.start();
  });
  afterEach(async function () {
    await fake.close();
  });

  describe("environment", function () {
    const env = (e: Record<string, string>) =>
      readChatSafetyEnv(e, () => undefined);
    it("is inert when the URL or the secret is blank, unset or a placeholder", function () {
      expect(env({})).toBeNull();
      expect(
        env({ MODERATION_SETTINGS_URL: "http://messenger-api:4004" })
      ).toBeNull();
      expect(env({ MODERATION_SETTINGS_SECRET: "x" })).toBeNull();
      expect(
        env({ MODERATION_SETTINGS_URL: "  ", MODERATION_SETTINGS_SECRET: "x" })
      ).toBeNull();
      expect(
        env({
          MODERATION_SETTINGS_URL: "${MODERATION_SETTINGS_URL}",
          MODERATION_SETTINGS_SECRET: "x",
        })
      ).toBeNull();
      expect(
        env({
          MODERATION_SETTINGS_URL: "http://messenger-api:4004",
          MODERATION_SETTINGS_SECRET: "${MODERATION_SETTINGS_SECRET}",
        })
      ).toBeNull();
    });
    it("takes https anywhere and plain http only for an internal host", function () {
      const good = (u: string) =>
        env({ MODERATION_SETTINGS_URL: u, MODERATION_SETTINGS_SECRET: "x" });
      expect(good("https://example.org/")?.url).toBe("https://example.org");
      for (const u of [
        "http://messenger-api:4004/",
        "http://localhost:4004",
        "http://127.0.0.1:4004",
        "http://10.1.2.3:4004",
        "http://thing.internal",
        "http://thing.local",
      ]) {
        expect(good(u)).not.toBeNull();
      }
      for (const u of [
        "http://example.org",
        "http://8.8.8.8",
        "ftp://x",
        "x",
        "http://",
      ]) {
        expect(good(u)).toBeNull();
      }
    });
    it("warns once, in plain words, when the deploy mode is blank or unknown (the bot is then off)", function () {
      const base = {
        MODERATION_SETTINGS_URL: "http://messenger-api:4004",
        MODERATION_SETTINGS_SECRET: SECRET,
      };
      const lines: string[] = [];
      readChatSafetyEnv(base, (m) => lines.push(m));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("off by the deploy setting");
      expect(lines[0]).not.toContain(SECRET);
      lines.length = 0;
      readChatSafetyEnv({ ...base, MODERATION_BOT_MODE: "refuse" }, (m) =>
        lines.push(m)
      );
      expect(lines).toHaveLength(1);
      lines.length = 0;
      readChatSafetyEnv({ ...base, MODERATION_BOT_MODE: "report" }, (m) =>
        lines.push(m)
      );
      expect(lines).toEqual([]);
    });
    it("a blank or unknown deploy mode is off; the secret is never in the result's printed form", function () {
      const base = {
        MODERATION_SETTINGS_URL: "http://messenger-api:4004",
        MODERATION_SETTINGS_SECRET: SECRET,
      };
      expect(env(base)?.deployMode).toBe("off");
      expect(env({ ...base, MODERATION_BOT_MODE: "refuse" })?.deployMode).toBe(
        "off"
      );
      expect(
        env({ ...base, MODERATION_BOT_MODE: " Redact " })?.deployMode
      ).toBe("redact");
      expect(env({ ...base, MODERATION_BOT_MODE: "report" })?.deployMode).toBe(
        "report"
      );
      expect(JSON.stringify(env(base))).not.toContain(SECRET);
      expect(String(env(base))).not.toContain(SECRET);
    });
  });

  describe("one poll", function () {
    it("sends the secret header, applies a valid ruleset and reports what it runs", async function () {
      fake.script = [ok(doc(3, "report", [["blocked_host", "example.org"]]))];
      const cs = make("redact");
      await cs.pollOnce();
      expect(fake.gets[0]?.["x-gracenotes-service-secret"]).toBe(SECRET);
      expect(fake.hits[0]).toBe("GET /internal/chat-safety/ruleset");
      expect(cs.version()).toBe(3);
      expect(cs.mode()).toBe("report"); // the less strict of redact and report
      expect(cs.kit().blocked_hosts).toEqual(["example.org"]);
      expect(fake.posts).toHaveLength(1);
      const post = fake.posts[0];
      expect(fake.hits[1]).toBe("POST /internal/chat-safety/consumer-report");
      expect(post?.headers["x-gracenotes-service-secret"]).toBe(SECRET);
      expect(Object.keys(post?.body).sort()).toEqual([
        "appliedVersion",
        "consumer",
        "effectiveMode",
        "reportedAt",
      ]);
      expect(post?.body.consumer).toBe("draupnir");
      expect(post?.body.effectiveMode).toBe("report");
      expect(post?.body.appliedVersion).toBe(3);
      expect(new Date(post?.body.reportedAt).toISOString()).toBe(
        post?.body.reportedAt
      );
    });

    it("the GUI alone never exceeds the deploy mode; a blank deploy mode is off", async function () {
      fake.script = [ok(doc(1, "redact"))];
      const a = make("report");
      await a.pollOnce();
      expect(a.mode()).toBe("report");
      const b = make("off");
      await b.pollOnce();
      expect(b.mode()).toBe("off");
    });

    it("sends If-None-Match and keeps the copy on 304", async function () {
      fake.script = [ok(doc(3)), { status: 304 }];
      const cs = make();
      await cs.pollOnce();
      await cs.pollOnce();
      expect(fake.gets[0]?.["if-none-match"]).toBeUndefined();
      expect(fake.gets[1]?.["if-none-match"]).toBe('"v3"');
      expect(cs.version()).toBe(3);
      expect(fake.posts).toHaveLength(2);
    });

    it("does not follow a redirect (the secret would follow)", async function () {
      fake.script = [
        { status: 302, headers: { location: `${fake.url}/elsewhere` } },
      ];
      const cs = make();
      await cs.pollOnce();
      expect(fake.hits).not.toContain("GET /elsewhere");
      expect(cs.version()).toBeNull();
      expect(cs.mode()).toBe("redact");
    });

    for (const [name, step] of [
      ["404", { status: 404, body: '{"code":"NO_PUBLISHED_VERSION"}' }],
      ["401", { status: 401, body: "{}" }],
      ["403", { status: 403, body: "{}" }],
      ["500", { status: 500, body: "{}" }],
      ["503", { status: 503 }],
      ["not json", { status: 200, body: "not json" }],
      ["bad version", { status: 200, body: '{"version":"x"}' }],
      ["unknown mode", ok(doc(5, "bogus"))],
      [
        "over a cap",
        ok(
          doc(
            5,
            "redact",
            Array.from(
              { length: 101 },
              (_, i) => ["blocked_host", `h${i}.example`] as [string, string]
            )
          )
        ),
      ],
      [
        "a ruleset that changes a pinned vector",
        ok(doc(5, "redact", [["blocked_host", "zoom.us"]])),
      ],
    ] as [string, Step][]) {
      it(`${name}: the built-in kit stays and the poll still reports`, async function () {
        fake.script = [step];
        const cs = make("report");
        const before = cs.kit();
        await cs.pollOnce();
        expect(cs.kit()).toBe(before);
        expect(cs.version()).toBeNull();
        expect(cs.mode()).toBe("report");
        expect(fake.posts[0]?.body.effectiveMode).toBe("report");
        expect(fake.posts[0]?.body.appliedVersion).toBeNull();
      });
    }

    it("a failure after a good copy keeps that copy", async function () {
      fake.script = [
        ok(doc(4, "report", [["blocked_host", "example.org"]])),
        { status: 500 },
      ];
      const cs = make();
      await cs.pollOnce();
      const good = cs.kit();
      await cs.pollOnce();
      expect(cs.kit()).toBe(good);
      expect(cs.version()).toBe(4);
    });

    it("an older version is ignored, a newer one replaces", async function () {
      fake.script = [ok(doc(5)), ok(doc(4, "off")), ok(doc(6, "report"))];
      const cs = make();
      await cs.pollOnce();
      await cs.pollOnce();
      expect(cs.version()).toBe(5);
      expect(cs.mode()).toBe("redact");
      await cs.pollOnce();
      expect(cs.version()).toBe(6);
      expect(cs.mode()).toBe("report");
    });

    it("a lowered mode is kept indefinitely when the server goes quiet, and the report says so", async function () {
      fake.script = [ok(doc(2, "off"))];
      const cs = make("redact");
      await cs.pollOnce();
      expect(cs.mode()).toBe("off");
      fake.script = [{ status: 503 }];
      for (let i = 0; i < 40; i++) {
        await cs.pollOnce();
      }
      expect(cs.mode()).toBe("off");
      const last = fake.posts[fake.posts.length - 1]?.body;
      expect(last.effectiveMode).toBe("off");
      expect(last.appliedVersion).toBe(2);
      await fake.close();
      await cs.pollOnce(); // refused connection: still no throw, still off
      expect(cs.mode()).toBe("off");
      await fake.start();
    });

    it("a failed report is ignored", async function () {
      fake.reportStatus = 500;
      fake.script = [ok(doc(3))];
      const cs = make();
      await cs.pollOnce();
      expect(cs.version()).toBe(3);
    });

    it("deploy mode off: no fetch at all, still reports off with no version", async function () {
      fake.script = [ok(doc(3))];
      const cs = make("off");
      await cs.pollOnce();
      expect(fake.gets).toHaveLength(0);
      expect(fake.posts[0]?.body.effectiveMode).toBe("off");
      expect(fake.posts[0]?.body.appliedVersion).toBeNull();
    });

    it("a body over 256 KB is refused", async function () {
      fake.script = [
        {
          status: 200,
          body: JSON.stringify({ ...doc(3), pad: "x".repeat(300_000) }),
        },
      ];
      const cs = make();
      await cs.pollOnce();
      expect(cs.version()).toBeNull();
    });

    it("a server that sends headers and then nothing is cut off at the socket deadline", async function () {
      fake.script = [{ status: 200, stall: true }];
      const cs = make("redact", { socketMs: 150, totalMs: 5000 });
      const t = Date.now();
      await cs.pollOnce();
      expect(Date.now() - t).toBeLessThan(2500);
      expect(cs.version()).toBeNull();
      expect(fake.posts).toHaveLength(1);
    });

    it("a server that trickles a byte at a time is cut off at the total deadline", async function () {
      fake.script = [{ status: 200, trickle: 40 }];
      const cs = make("redact", { socketMs: 1000, totalMs: 400 });
      const t = Date.now();
      await cs.pollOnce();
      expect(Date.now() - t).toBeLessThan(2500);
      expect(cs.version()).toBeNull();
    });

    it("a slow answer to the first request never throws and never holds a second poll", async function () {
      fake.script = [ok(doc(3), { delay: 200 })];
      const cs = make();
      await Promise.all([cs.pollOnce(), cs.pollOnce()]);
      expect(fake.gets).toHaveLength(1);
    });

    it("never logs the secret or the URL, and logs a cause only when it changes", async function () {
      fake.script = [{ status: 500 }];
      const cs = make();
      await cs.pollOnce();
      await cs.pollOnce();
      await cs.pollOnce();
      expect(logs).toHaveLength(1);
      const all = logs.join("\n");
      expect(all).not.toContain(SECRET);
      expect(all).not.toContain(fake.url);
      expect(all).not.toContain("127.0.0.1");
    });
  });

  describe("timer", function () {
    it("the first poll is about 2 s after start, then 60 s times a jitter of 0.85 to 1.15", function () {
      const waits: number[] = [];
      let r = 0;
      const cs = make("redact", {
        random: () => r,
        schedule: (_fn, ms) => {
          waits.push(ms);
          return { cancel: () => undefined };
        },
      });
      expect(cs.nextDelay()).toBe(51_000);
      r = 1;
      expect(cs.nextDelay()).toBe(69_000);
      r = 0.5;
      expect(cs.nextDelay()).toBe(60_000);
      cs.start();
      expect(waits).toEqual([2000]);
    });
    it("stop cancels the pending poll and start twice makes one timer", function () {
      let live = 0;
      const cs = make("redact", {
        schedule: () => {
          live++;
          return { cancel: () => void live-- };
        },
      });
      cs.start();
      cs.start();
      expect(live).toBe(1);
      cs.stop();
      expect(live).toBe(0);
    });
  });

  describe("the swap", function () {
    it("kit() is one reference that changes whole: a reader holding the old one is unaffected", async function () {
      fake.script = [ok(doc(3, "report", [["blocked_host", "example.org"]]))];
      const cs = make();
      const held = cs.kit();
      await cs.pollOnce();
      expect(cs.kit()).not.toBe(held);
      expect(held.blocked_hosts).toBeUndefined();
    });
  });
});
