// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

/**
 * The settings client (plan 261205-AP-CT00 P2): polls
 * GET /internal/chat-safety/ruleset about once a minute and reports back on every
 * poll. It mirrors the Synapse module's poller.py.
 *
 * Never throws and never sits on the message path: a poll builds a whole new Live
 * and swaps one reference. Anything that is not a 200 that validates keeps the
 * last good copy (or the built-in kit). The service secret goes in a header only
 * and is never logged; redirects are refused (they would carry it elsewhere).
 */
import * as net from "net";
import { kit as builtInKit } from "../moderation-kit";
import { Kit } from "../moderation-kit/types";
import {
  DRAUPNIR_MODES,
  DraupnirMode,
  Live,
  buildLive,
  builtInLive,
  effectiveMode,
} from "./overrides";
import { VectorFile } from "./vectorCheck";

const MAX_BODY = 256 * 1024;
const SECRET_HEADER = "x-gracenotes-service-secret";

export type ChatSafetyConfig = {
  url: string;
  secret: string;
  /** The deploy-time (Coolify) mode; blank or unknown is off. */
  deployMode: DraupnirMode;
};

/** A bare service name (no dot), localhost, or a private or loopback address: the internal network, never the internet. */
function internalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "") {
    return false;
  }
  if (net.isIPv4(h)) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ); // link-local 169.254.x (cloud metadata) is not internal
  }
  if (net.isIPv6(h)) {
    return h === "::1" || /^f[cd]/.test(h);
  }
  return !h.includes(".") || h.endsWith(".internal") || h.endsWith(".local");
}

/**
 * The client's configuration from the environment, or null when it is not
 * configured (URL or secret blank, unset or an unexpanded placeholder, or a URL
 * that is not allowed): everything is then inert and nothing changes.
 */
export function readChatSafetyEnv(
  env: Record<string, string | undefined>,
  warn: (message: string) => void = () => undefined
): ChatSafetyConfig | null {
  const url = (env["MODERATION_SETTINGS_URL"] ?? "").trim();
  const secretRaw = (env["MODERATION_SETTINGS_SECRET"] ?? "").trim();
  const secret = secretRaw.startsWith("${") ? "" : secretRaw;
  if (url === "" || secret === "") {
    return null;
  }
  let ok = false;
  try {
    const u = new URL(url);
    ok =
      !url.includes("${") &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" && internalHost(u.hostname)));
  } catch {
    ok = false;
  }
  if (!ok) {
    warn(
      "chat safety: MODERATION_SETTINGS_URL is not allowed (https, or http to an internal host only): the settings client is off"
    );
    return null;
  }
  const word = (env["MODERATION_BOT_MODE"] ?? "").trim().toLowerCase();
  const known = (DRAUPNIR_MODES as readonly string[]).includes(word);
  if (!known) {
    warn(
      word === ""
        ? "chat safety: MODERATION_BOT_MODE is blank, so the bot is off by the deploy setting and judges nothing until it is set to report or redact"
        : "chat safety: MODERATION_BOT_MODE is not off, report or redact, so the bot is off by the deploy setting and judges nothing"
    );
  }
  const config = {
    url: url.replace(/\/+$/, ""),
    deployMode: (DRAUPNIR_MODES as readonly string[]).includes(word)
      ? (word as DraupnirMode)
      : "off",
  } as ChatSafetyConfig;
  // not enumerable, so printing or serialising the config can never show it
  Object.defineProperty(config, "secret", { value: secret, enumerable: false });
  return config;
}

/** What a protection reads per event: the effective mode and the kit in force. */
export type ChatSafetyView = Pick<ChatSafety, "mode" | "kit">;

export type ChatSafetyOptions = {
  log?: (message: string) => void;
  /** Longest wait for any one socket event (headers, or the next chunk). */
  socketMs?: number;
  /** Longest a whole request may take. */
  totalMs?: number;
  random?: () => number;
  schedule?: (fn: () => void, ms: number) => { cancel: () => void };
};

type Answer = {
  status: number;
  etag: string | null;
  body: Buffer | null;
  cause?: string;
};

const defaultSchedule = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  t.unref(); // a pending poll never keeps the process alive
  return {
    cancel: () => {
      clearTimeout(t);
    },
  };
};

export class ChatSafety {
  private state: Live;
  private etag: string | null = null;
  private lastCause: string | null = null;
  private busy = false;
  private timer: { cancel: () => void } | null = null;
  private stopped = true;
  private readonly log: (message: string) => void;
  private readonly socketMs: number;
  private readonly totalMs: number;
  private readonly random: () => number;
  private readonly schedule: NonNullable<ChatSafetyOptions["schedule"]>;

  constructor(
    private readonly config: ChatSafetyConfig,
    private readonly base: Kit = builtInKit,
    private readonly vectors: VectorFile,
    options: ChatSafetyOptions = {}
  ) {
    this.state = builtInLive(base);
    this.log = options.log ?? (() => undefined);
    this.socketMs = options.socketMs ?? 3000;
    this.totalMs = options.totalMs ?? 10_000;
    this.random = options.random ?? Math.random;
    this.schedule = options.schedule ?? defaultSchedule;
  }

  /** The kit to judge with. One reference, replaced whole; read it once per event. */
  kit(): Kit {
    return this.state.kit;
  }

  /** The published version in force, or null while running the built-in kit. */
  version(): number | null {
    return this.state.version;
  }

  /** CT00: the less strict of the deploy-time mode and the published one. Kept as long as the last good copy is. */
  mode(): DraupnirMode {
    return effectiveMode(this.config.deployMode, this.state.publishedMode);
  }

  /** About 60 s, jittered so replicas never poll in step. */
  nextDelay(): number {
    return Math.round(60_000 * (0.85 + 0.3 * this.random()));
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.stopped = false;
    this.arm(2000);
  }

  stop(): void {
    this.stopped = true;
    this.timer?.cancel();
    this.timer = null;
  }

  private arm(ms: number): void {
    this.timer = this.schedule(() => {
      this.timer = null;
      void this.pollOnce().finally(() => {
        if (!this.stopped && this.timer === null) {
          this.arm(this.nextDelay());
        }
      });
    }, ms);
  }

  /** One poll then one report. Never throws; a second call while one is running does nothing. */
  async pollOnce(): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      if (this.config.deployMode !== "off") {
        await this.fetchRuleset();
      }
    } catch (e) {
      this.failed(e instanceof Error ? e.name : "error");
    }
    try {
      await this.report();
    } catch {
      // a failed report is ignored: no retry, no block
    } finally {
      this.busy = false;
    }
  }

  private async fetchRuleset(): Promise<void> {
    const headers: Record<string, string> = {
      [SECRET_HEADER]: this.config.secret,
      accept: "application/json",
    };
    if (this.etag !== null) {
      headers["if-none-match"] = this.etag;
    }
    const a = await this.request(
      "GET",
      "/internal/chat-safety/ruleset",
      headers,
      undefined,
      true
    );
    if (a.cause !== undefined) {
      this.failed(a.cause);
      return;
    }
    if (a.status === 304) {
      return;
    }
    if (a.status !== 200 || a.body === null) {
      this.failed(`http_${a.status}`);
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(a.body.toString("utf8"));
    } catch {
      this.failed("not_json");
      return;
    }
    const live = buildLive(this.base, this.vectors, body);
    if (live === null || live.version === null) {
      this.failed("rejected");
      return;
    }
    if (this.state.version !== null && live.version < this.state.version) {
      // an older body (replay, stale cache) never replaces a newer one
      this.failed("older_version");
      return;
    }
    this.state = live; // the one swap
    this.etag = a.etag ?? `"v${live.version}"`;
    this.lastCause = null;
    this.log(
      `chat safety ruleset applied version=${live.version} published_mode=${String(live.publishedMode)}`
    );
  }

  private async report(): Promise<void> {
    const body = JSON.stringify({
      consumer: "draupnir",
      effectiveMode: this.mode(),
      appliedVersion: this.state.version,
      reportedAt: new Date().toISOString(),
    });
    await this.request(
      "POST",
      "/internal/chat-safety/consumer-report",
      {
        [SECRET_HEADER]: this.config.secret,
        "content-type": "application/json",
      },
      body,
      false
    );
  }

  private failed(why: string): void {
    if (why !== this.lastCause) {
      // one line per change of cause, not one a minute; never the URL or the secret
      this.log(
        `chat safety ruleset poll failed cause=${why}: keeping version ${this.state.version ?? "built-in"}`
      );
    }
    this.lastCause = why;
  }

  /** fetch with no redirects, a per-socket idle limit, a total limit and a body cap. Never throws. */
  private async request(
    method: string,
    path: string,
    headers: Record<string, string>,
    body: string | undefined,
    readBody: boolean
  ): Promise<Answer> {
    const ctl = new AbortController();
    let idle: NodeJS.Timeout | undefined;
    const arm = (): void => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        ctl.abort();
      }, this.socketMs);
    };
    const total = setTimeout(() => {
      ctl.abort();
    }, this.totalMs);
    arm();
    try {
      const res = await fetch(this.config.url + path, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        redirect: "manual",
        signal: ctl.signal,
      });
      const etag = res.headers.get("etag");
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        return {
          status: res.status,
          etag: null,
          body: null,
          cause: "redirect",
        };
      }
      if (!readBody || res.status !== 200 || res.body === null) {
        await res.body?.cancel().catch(() => undefined);
        return { status: res.status, etag, body: null };
      }
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        arm();
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        size += value.length;
        if (size > MAX_BODY) {
          ctl.abort();
          return { status: 200, etag, body: null, cause: "too_large" };
        }
        chunks.push(value);
      }
      return { status: 200, etag, body: Buffer.concat(chunks) };
    } catch (e) {
      // the class name only: a message could carry the URL
      return {
        status: 0,
        etag: null,
        body: null,
        cause: ctl.signal.aborted
          ? "timeout"
          : e instanceof Error
            ? e.name
            : "error",
      };
    } finally {
      clearTimeout(idle);
      clearTimeout(total);
    }
  }
}
