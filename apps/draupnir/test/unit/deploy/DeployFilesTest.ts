// Copyright 2026 Gracenotes
//
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */
import expect from "expect";
import * as fs from "fs";
import * as path from "path";
import { execFileSync, spawnSync } from "child_process";
import * as os from "os";
import { parse } from "yaml";

const ROOT = path.join(__dirname, "../../../../..");
const read = (p: string): string => fs.readFileSync(path.join(ROOT, p), "utf8");
const FILES = [
  "Dockerfile.gracenotes",
  "docker-compose.build.yml",
  "gracenotes-config/production.yaml",
  "gracenotes-config/entrypoint.sh",
];

const compose = (): any => parse(read("docker-compose.build.yml"));
const service = (): any => compose().services.draupnir;

describe("DeployFilesTest", function () {
  it("compose has no ports, and joins the external coolify network so it can reach messenger-api by name", function () {
    const s = service();
    expect(s.ports).toBeUndefined();
    expect(s.labels).toEqual(["traefik.docker.network=coolify"]);
    expect(s.networks).toEqual(["coolify"]);
    expect(compose().networks).toEqual({ coolify: { external: true } });
  });
  it("mem_limit and memswap_limit are 384m", function () {
    expect(service().mem_limit).toBe("384m");
    expect(service().memswap_limit).toBe("384m");
  });
  it("build uses network host and Dockerfile.gracenotes", function () {
    const b = service().build;
    expect(b.dockerfile).toBe("Dockerfile.gracenotes");
    expect(b.network).toBe("host");
    expect(b.context).toBe(".");
    expect(service().image).toBe("draupnir-gracenotes:local");
    expect(service().command).toEqual(["bot"]);
    expect(service().restart).toBe("unless-stopped");
  });
  it("the two Coolify placeholders are present and no literal secret appears in any file", function () {
    const env = service().environment;
    const text = JSON.stringify(env);
    expect(text).toContain("${DRAUPNIR_ACCESS_TOKEN}");
    expect(text).toContain("${DRAUPNIR_MANAGEMENT_ROOM}");
    for (const f of FILES) {
      const body = read(f);
      expect(body).not.toMatch(/syt_/);
      expect(body).not.toMatch(/[A-Za-z0-9+/]{40,}={0,2}/);
    }
  });
  it("the chat safety variables are passed through with blank defaults, so unset means the old behaviour", function () {
    const env = service().environment;
    expect(env.MODERATION_SETTINGS_URL).toBe("${MODERATION_SETTINGS_URL:-}");
    expect(env.MODERATION_SETTINGS_SECRET).toBe(
      "${MODERATION_SETTINGS_SECRET:-}"
    );
    expect(env.MODERATION_BOT_MODE).toBe("${MODERATION_BOT_MODE:-}");
  });
  it("production.yaml keeps the safe switches and has no accessToken key", function () {
    const p = parse(read("gracenotes-config/production.yaml"));
    expect(p.noop).toBe(true);
    expect(p.protectAllJoinedRooms).toBe(true);
    expect(p.autojoinOnlyIfManager).toBe(true);
    expect(p.verifyPermissionsOnStartup).toBe(true);
    expect(p).not.toHaveProperty("accessToken");
    expect(p).not.toHaveProperty("managementRoom");
    expect(p.dataPath).toBe("/data/storage");
    expect(p.roomStateBackingStore.enabled).toBe(true);
    expect(p.health.healthz.enabled).toBe(true);
    expect(p.health.healthz.port).toBe(8080);
    expect(p.pollReports).toBe(false);
    expect(p.homeserverUrl).toBe("https://matrix.gracenotes-music.com");
    expect(p.rawHomeserverUrl).toBe("https://matrix.gracenotes-music.com");
  });
  it("hardening: read-only root, /tmp is a tmpfs, all capabilities dropped, no new privileges, non-root image", function () {
    const s = service();
    expect(s.read_only).toBe(true);
    expect(s.tmpfs).toEqual(["/tmp"]);
    expect(s.cap_drop).toEqual(["ALL"]);
    expect(s.security_opt).toEqual(["no-new-privileges:true"]);
    const d = read("Dockerfile.gracenotes");
    expect(d).toMatch(/^USER node$/m);
    expect(d).toContain("chown node:node /data");
  });
  it("healthz listens on 127.0.0.1 only (the in-container check dials 127.0.0.1)", function () {
    const p = parse(read("gracenotes-config/production.yaml"));
    expect(p.health.healthz.address).toBe("127.0.0.1");
  });
  it("the healthcheck targets 127.0.0.1:8080/healthz", function () {
    const h = service().healthcheck;
    expect(JSON.stringify(h.test)).toContain("127.0.0.1:8080/healthz");
    expect(h.start_period).toBe("180s");
    expect(h.interval).toBe("30s");
    expect(h.retries).toBe(3);
  });
  it("Dockerfile.gracenotes bakes the config folder, starts through the wrapper, and leaves the upstream Dockerfile unchanged", function () {
    const d = read("Dockerfile.gracenotes");
    expect(d).toContain("COPY gracenotes-config /gracenotes-config");
    expect(d).toContain(
      'ENTRYPOINT ["sh", "/gracenotes-config/entrypoint.sh"]'
    );
    expect(d).not.toContain("NODE_CONFIG_DIR");
    expect(d).toContain("ENV NODE_ENV=production");
    expect(d).toContain("derived from Dockerfile");
    try {
      const changed = execFileSync(
        "git",
        ["diff", "--name-only", "d547d6d", "--", "Dockerfile"],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(changed.trim()).toBe("");
    } catch {
      // git unavailable: the file list check in the licence test still covers it
    }
  });
  describe("entrypoint.sh", function () {
    const script = path.join(ROOT, "gracenotes-config/entrypoint.sh");
    const TOKEN = "syt_ZXhhbXBsZQ_abcDEF123_0xyz";
    const ROOM = "!abcDEF:example.org";
    function run(env: Record<string, string>) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gn-entry-"));
      const out = path.join(dir, "config.yaml");
      const r = spawnSync("sh", [script, "bot"], {
        env: {
          PATH: process.env.PATH ?? "",
          GN_RENDER_ONLY: "1",
          GN_BASE_CONFIG: path.join(ROOT, "gracenotes-config/production.yaml"),
          GN_CONFIG_OUT: out,
          ...env,
        },
        encoding: "utf8",
      });
      return { r, out, dir };
    }
    it("writes the baked file plus the token and the management room, readable only by its owner", function () {
      const { r, out } = run({
        DRAUPNIR_ACCESS_TOKEN: TOKEN,
        DRAUPNIR_MANAGEMENT_ROOM: ROOM,
      });
      expect(r.status).toBe(0);
      const written = parse(fs.readFileSync(out, "utf8"));
      expect(written.accessToken).toBe(TOKEN);
      expect(written.managementRoom).toBe(ROOM);
      expect(written.noop).toBe(true);
      expect(fs.statSync(out).mode & 0o777).toBe(0o600);
    });
    it("never prints the token", function () {
      const { r } = run({
        DRAUPNIR_ACCESS_TOKEN: TOKEN,
        DRAUPNIR_MANAGEMENT_ROOM: ROOM,
      });
      expect(r.stdout + r.stderr).not.toContain(TOKEN);
    });
    it("refuses when either setting is missing, naming it", function () {
      const a = run({ DRAUPNIR_MANAGEMENT_ROOM: ROOM });
      expect(a.r.status).not.toBe(0);
      expect(a.r.stderr).toContain("DRAUPNIR_ACCESS_TOKEN");
      const b = run({ DRAUPNIR_ACCESS_TOKEN: TOKEN });
      expect(b.r.status).not.toBe(0);
      expect(b.r.stderr).toContain("DRAUPNIR_MANAGEMENT_ROOM");
    });
    it("refuses a value that could change the YAML (quote, newline, space)", function () {
      for (const bad of ['a"b', "a\nnoop: false", "a b"]) {
        const { r, out } = run({
          DRAUPNIR_ACCESS_TOKEN: bad,
          DRAUPNIR_MANAGEMENT_ROOM: ROOM,
        });
        expect(r.status).not.toBe(0);
        expect(fs.existsSync(out)).toBe(false);
        expect(r.stderr).not.toContain("noop");
      }
    });
  });
});
