// 同一套服务开了两个进程时的网关口子（Hosted.elsewhere）和用户目录锁：
// - 不归本进程管的人：应用域名、/u/<id>/…、/api/tls-check、/apps-auth、网页文件、账号接口、普通接口、WebSocket 全部转给另一个进程，不加载也不报错；
// - 停用、删号先让那边停下再做这边；
// - 不写 elsewhere 时查询次数不变；
// - 非主人用户的目录锁：第二个实例等第一个放开后拿到，超时报错。
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { fauxProvider } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import type { AppRecord } from "../src/apps.ts";
import { OWNER_ID } from "../src/auth/accounts.ts";
import { Manage } from "../src/auth/manage.ts";
import { acquireDirLock } from "../src/backup-restore.ts";
import { assistantFilesDir } from "../src/config.ts";
import { openGateway, type Elsewhere, type Gateway, type Hosted } from "../src/gateway.ts";
import { BackupService } from "../src/backup.ts";
import { ChannelManager } from "../src/channels/manager.ts";
import { CleanupService } from "../src/cleanup.ts";
import { FeedService } from "../src/feed.ts";
import { IdeasService } from "../src/ideas.ts";
import { startHob } from "../src/main.ts";
import { hashPassword } from "../src/password.ts";
import { PiHost } from "../src/pi.ts";
import { PluginHost } from "../src/plugin-host.ts";
import { ProactiveService } from "../src/proactive.ts";
import { RoutineScheduler } from "../src/routines.ts";
import { UpdateChecker } from "../src/update-check.ts";
import { runInUserContext } from "../src/user-context.ts";
import { fakeHosted } from "./hosted-fake.ts";
import { freePorts, waitFor } from "./helpers.ts";

const [PORT_A, PORT_B, PORT_C, PORT_D] = await freePorts(4) as [number, number, number, number];

const APPS = "http://{app}--{user}.apps.test";
const RUNTIME_OPTIONS = {
  fetchImpl: async () => new Response("{}", { status: 404 }),
  pluginFetchImpl: async () => new Response("{}", { status: 404 }),
};
const createPi = (userHome: string) => new PiHost({
  home: userHome,
  engineDir: join(userHome, "system", "engine"),
  nativeProviders: [fauxProvider({ provider: "hob-faux", models: [{ id: "faux-1", contextWindow: 200_000 }] }).provider],
});

interface Reply { status: number; body: any; text: string; headers: Record<string, string | string[] | undefined>; cookie: string }
function ask(port: number, base: string, method: string, path: string, options: { body?: unknown; headers?: Record<string, string>; cookie?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const req = httpRequest({
      host: "127.0.0.1",
      port,
      method,
      path,
      headers: {
        host: new URL(base).host,
        "accept-language": "zh-CN",
        ...(body ? { "content-type": "application/json", origin: base } : {}),
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...options.headers,
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: unknown;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode!, body: json, text, headers: res.headers, cookie: (res.headers["set-cookie"] ?? []).map((item) => item.split(";")[0]).join("; ") });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

describe("Hosted.elsewhere 转发与交接口子", () => {
  let home: string, port: number, base: string, gateway: Gateway, server: ReturnType<typeof serve>;
  const stopping = new AbortController();
  const remoteUsers = new Set<string>();
  const seenFetch: { userId: string; method: string; url: string; host: string | null }[] = [];
  const seenUpgrade: { userId: string; url: string }[] = [];
  const unloadOrder: string[] = [];
  const wss = new WebSocketServer({ noServer: true });
  let localUser: { id: string; cookie: string };
  let remoteUser: { id: string; cookie: string };
  const fake = fakeHosted();

  beforeAll(async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "hob-elsewhere-")));
    mkdirSync(join(home, "web"), { recursive: true });
    writeFileSync(join(home, "web", "index.html"), "<title>Local Web</title>");

    let handler: (request: Request, remote: string | undefined) => Promise<Response> = async () => new Response("starting", { status: 503 });
    server = serve({ fetch: (request, env) => handler(request, env.incoming.socket.remoteAddress), port: PORT_A, hostname: "127.0.0.1" });
    await new Promise<void>((done) => (server.listening ? done() : server.once("listening", done)));
    port = (server.address() as AddressInfo).port;
    base = `http://hob.test:${port}`;

    const hosted: Hosted = {
      ...fake.hosted,
      elsewhere: async (account): Promise<Elsewhere | undefined> => {
        if (!remoteUsers.has(account.id)) return undefined;
        return {
          fetch: async (request) => {
            seenFetch.push({ userId: account.id, method: request.method, url: request.url, host: request.headers.get("host") });
            const url = new URL(request.url);
            if (url.pathname === "/api/tls-check") return new Response(null, { status: 200 });
            return new Response(JSON.stringify({ from: "peer", userId: account.id, path: `${url.pathname}${url.search}` }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          },
          upgrade: (req, socket, head) => {
            seenUpgrade.push({ userId: account.id, url: req.url ?? "" });
            wss.handleUpgrade(req, socket, head, (ws) => {
              ws.send(JSON.stringify({ from: "peer", userId: account.id, url: req.url }));
            });
          },
          unload: async () => {
            unloadOrder.push(`peer:${account.id}`);
          },
        };
      },
    };

    gateway = await openGateway({
      home,
      webDir: join(home, "web"),
      port,
      shutdownSignal: stopping.signal,
      createPi,
      sandboxProblem: async () => undefined,
      hosted,
      config: {
        host: "127.0.0.1",
        port,
        passwordHash: hashPassword("owner-password"),
        cookieSecret: "server-secret",
        apps: { sameOrigin: false, port: false, url: APPS },
        multiUser: { url: base, ownerEmail: "owner@example.com", signUp: "open" },
      },
      runtimeOptions: RUNTIME_OPTIONS,
    });
    handler = gateway.fetch;
    server.on("upgrade", gateway.upgrade);

    const joinUser = async (email: string) => {
      const signed = await ask(port, base, "POST", "/api/auth/sign-up", { body: { email, password: "member-password" } });
      const me = await ask(port, base, "GET", "/api/me", { cookie: signed.cookie });
      return { id: me.body.id as string, cookie: signed.cookie };
    };
    localUser = await joinUser("local@example.com");
    remoteUser = await joinUser("remote@example.com");
    remoteUsers.add(remoteUser.id);
  }, 60_000);

  afterAll(async () => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    gateway?.disconnect();
    stopping.abort();
    server?.close();
    await gateway?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it("归另一个进程管的用户的各类 HTTP 请求和 WebSocket 全部转发，本进程不加载他", async () => {
    // 未登录请求留在本进程
    expect((await ask(port, base, "GET", "/")).text).toContain("Local Web");
    expect((await ask(port, base, "GET", "/api/auth/info")).status).toBe(200);

    // 归本进程的用户走本地
    expect((await ask(port, base, "GET", "/api/me", { cookie: localUser.cookie })).body.id).toBe(localUser.id);
    expect((await ask(port, base, "GET", "/", { cookie: localUser.cookie })).text).toContain("Local Web");

    // 归另一个进程的用户：网页文件、/api/auth/*、/api/me、普通接口
    for (const path of ["/", "/api/auth/info", "/api/me", "/api/bootstrap"]) {
      const res = await ask(port, base, "GET", path, { cookie: remoteUser.cookie });
      expect(res.status, path).toBe(200);
      expect(res.body, path).toMatchObject({ from: "peer", userId: remoteUser.id, path });
    }

    // 应用域名
    const appRes = await ask(port, base, "GET", "/hello", { headers: { host: `demo--${remoteUser.id}.apps.test` } });
    expect(appRes.body).toMatchObject({ from: "peer", userId: remoteUser.id, path: "/hello" });

    // /u/<id>/api/webhooks/in/...
    const hookRes = await ask(port, base, "POST", `/u/${remoteUser.id}/api/webhooks/in/hook1`, { body: { ping: 1 } });
    expect(hookRes.body).toMatchObject({ from: "peer", userId: remoteUser.id, path: `/u/${remoteUser.id}/api/webhooks/in/hook1` });

    // /api/tls-check
    const tlsRes = await ask(port, base, "GET", `/api/tls-check?domain=demo--${remoteUser.id}.apps.test`);
    expect(tlsRes.status).toBe(200);

    // /apps-auth（即使发起人是本地用户或未登录，只要应用主人在那边就转过去）
    const authAppsRes = await ask(port, base, "GET", `/apps-auth?app=demo&next=${encodeURIComponent(`http://demo--${remoteUser.id}.apps.test/`)}`, { cookie: localUser.cookie });
    expect(authAppsRes.body).toMatchObject({ from: "peer", userId: remoteUser.id });

    // WebSocket：/api/events/ws 和 /u/<id>/api/computers/link
    for (const wsPath of ["/api/events/ws?clientId=c1", `/u/${remoteUser.id}/api/computers/link`]) {
      const received: any[] = [];
      const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`, {
        headers: { origin: base, ...(wsPath.startsWith("/u/") ? {} : { cookie: remoteUser.cookie }) },
      });
      ws.on("message", (data) => received.push(JSON.parse(String(data))));
      await waitFor(() => received.length > 0);
      expect(received[0]).toMatchObject({ from: "peer", userId: remoteUser.id, url: wsPath });
      ws.close();
    }

    // 另一个进程的用户从未在本进程加载
    expect(gateway.pool.loadedIds()).not.toContain(remoteUser.id);
    expect(seenFetch.length).toBeGreaterThanOrEqual(7);
    expect(seenUpgrade).toHaveLength(2);
  });

  it("pool.active 和 pool.tick 不加载归另一个进程的用户，也不报错", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await gateway.accounts.setWake(remoteUser.id, new Date(Date.now() - 10_000));
      await gateway.pool.tick();
      expect(gateway.pool.loadedIds()).not.toContain(remoteUser.id);
      expect(errors).not.toHaveBeenCalled();
      await expect(gateway.pool.acquire(remoteUser.id)).rejects.toThrow();
      expect(gateway.pool.loadedIds()).not.toContain(remoteUser.id);
    } finally {
      errors.mockRestore();
    }
  });

  it("停用和删号先让另一个进程停下，再做本进程的清理", async () => {
    const manage = new Manage(fake.inside);
    const realUnload = gateway.pool.unload.bind(gateway.pool);
    const spy = vi.spyOn(gateway.pool, "unload").mockImplementation(async (id) => {
      unloadOrder.push(`local:${id}`);
      return realUnload(id);
    });
    try {
      await manage.patchUser(remoteUser.id, { disabled: true });
      expect(unloadOrder).toEqual([`peer:${remoteUser.id}`, `local:${remoteUser.id}`]);

      unloadOrder.length = 0;
      await manage.removeUser(remoteUser.id);
      expect(unloadOrder).toEqual([`peer:${remoteUser.id}`, `local:${remoteUser.id}`]);
      expect(await gateway.accounts.get(remoteUser.id)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("不接 elsewhere 时查询次数不变，以及目录锁", () => {
  let home: string, port: number, base: string, gateway: Gateway, server: ReturnType<typeof serve>;
  const stopping = new AbortController();
  let member: { id: string; cookie: string };

  beforeAll(async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "hob-no-elsewhere-")));
    mkdirSync(join(home, "web"), { recursive: true });
    writeFileSync(join(home, "web", "index.html"), "<title>Plain</title>");

    let handler: (request: Request, remote: string | undefined) => Promise<Response> = async () => new Response("starting", { status: 503 });
    server = serve({ fetch: (request, env) => handler(request, env.incoming.socket.remoteAddress), port: PORT_B, hostname: "127.0.0.1" });
    await new Promise<void>((done) => (server.listening ? done() : server.once("listening", done)));
    port = (server.address() as AddressInfo).port;
    base = `http://hob.test:${port}`;

    gateway = await openGateway({
      home,
      webDir: join(home, "web"),
      port,
      shutdownSignal: stopping.signal,
      createPi,
      sandboxProblem: async () => undefined,
      config: {
        host: "127.0.0.1",
        port,
        passwordHash: hashPassword("owner-password"),
        cookieSecret: "server-secret",
        apps: { sameOrigin: false, port: false, url: APPS },
        multiUser: { url: base, ownerEmail: "owner@example.com", signUp: "open" },
      },
      runtimeOptions: RUNTIME_OPTIONS,
    });
    handler = gateway.fetch;
    server.on("upgrade", gateway.upgrade);

    const signed = await ask(port, base, "POST", "/api/auth/sign-up", { body: { email: "plain@example.com", password: "member-password" } });
    const me = await ask(port, base, "GET", "/api/me", { cookie: signed.cookie });
    member = { id: me.body.id, cookie: signed.cookie };
    // 先加载一次，后面的测试只量已加载用户每条请求的账号查询次数
    const { user, release } = await gateway.pool.acquire(member.id);
    runInUserContext(user.runtime.context, () => {
      const assistantId = user.runtime.store.assistants()[0]!.id;
      const dir = join(assistantFilesDir(user.runtime.home, assistantId), "leaf");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "index.html"), "leaf");
      user.runtime.apps.save({ id: "leaf", name: "Leaf", summary: "", assistantId, dir, web: true, access: "public", running: true, status: "running", since: new Date().toISOString(), createdAt: new Date().toISOString(), autostart: false } satisfies AppRecord);
    });
    release();
  }, 60_000);

  afterAll(async () => {
    gateway?.disconnect();
    stopping.abort();
    server?.close();
    await gateway?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it("不接 elsewhere 时每个请求查账号的次数和以前一样", async () => {
    const identifySpy = vi.spyOn(gateway.accounts, "identify");
    const getSpy = vi.spyOn(gateway.accounts, "get");
    const count = async (fn: () => Promise<unknown>) => {
      identifySpy.mockClear();
      getSpy.mockClear();
      await fn();
      return { identify: identifySpy.mock.calls.length, get: getSpy.mock.calls.length };
    };

    // 静态页和公开认证接口不查账号（即使带着 Cookie）
    expect(await count(() => ask(port, base, "GET", "/", { cookie: member.cookie }))).toEqual({ identify: 0, get: 0 });
    expect(await count(() => ask(port, base, "GET", "/api/auth/info", { cookie: member.cookie }))).toEqual({ identify: 0, get: 0 });
    // 需要登录的账号接口和普通接口各只查一次 identify、零次 get
    expect(await count(() => ask(port, base, "GET", "/api/me", { cookie: member.cookie }))).toEqual({ identify: 1, get: 0 });
    expect(await count(() => ask(port, base, "GET", "/api/bootstrap", { cookie: member.cookie }))).toEqual({ identify: 1, get: 0 });
    // 应用域名只查一次 get、零次 identify
    expect(await count(() => ask(port, base, "GET", "/", { headers: { host: `leaf--${member.id}.apps.test` } }))).toEqual({ identify: 0, get: 1 });
    // /apps-auth 查一次 get 和一次 identify
    expect(await count(() => ask(port, base, "GET", `/apps-auth?app=leaf&next=${encodeURIComponent(`http://leaf--${member.id}.apps.test/`)}`, { cookie: member.cookie }))).toEqual({ identify: 1, get: 1 });

    identifySpy.mockRestore();
    getSpy.mockRestore();
  });

  it("目录锁：第二个实例拿不到锁时等，第一个放开后拿到；超时报错", async () => {
    const userHome = gateway.pool.homeOf(member.id);
    // 现在 gateway.pool 加载着 member，拿着它的目录锁
    expect(gateway.pool.loadedIds()).toContain(member.id);
    expect(existsSync(join(userHome, "system", "hob.lock.db"))).toBe(true);

    // 超时场景：一直不放开会报错
    await expect(acquireDirLock(userHome, 150)).rejects.toThrow(/正被另一个进程使用/);

    // 第二个实例（另一份 UserPool 共享同一用户目录）等待第一个放开
    const home2 = realpathSync(mkdtempSync(join(tmpdir(), "hob-lock-peer-")));
    const stopping2 = new AbortController();
    let gateway2: Gateway | undefined;
    try {
      gateway2 = await openGateway({
        home: home2,
        webDir: join(home, "web"),
        port: PORT_C,
        shutdownSignal: stopping2.signal,
        createPi,
        sandboxProblem: async () => undefined,
        config: {
          host: "127.0.0.1",
          port: PORT_C,
          passwordHash: hashPassword("owner-password"),
          cookieSecret: "server-secret",
          apps: { sameOrigin: false, port: false, url: APPS },
          multiUser: { url: `http://hob.test:${PORT_C}`, ownerEmail: "owner@example.com", signUp: "open" },
        },
        runtimeOptions: RUNTIME_OPTIONS,
      });
      // 让第二份实例指向同一个用户目录和同一个账号 ID
      const realHomeOf = gateway2.pool.homeOf.bind(gateway2.pool);
      vi.spyOn(gateway2.pool, "homeOf").mockImplementation((id) => (id === member.id ? userHome : realHomeOf(id)));
      const store2 = await gateway2.accounts.store();
      const now = new Date();
      await store2.create({ model: "user", forceAllowId: true, data: { id: member.id, email: "plain@example.com", name: "plain", emailVerified: true, role: "member", disabled: false, createdAt: now, updatedAt: now } });

      let acquired = false;
      const waiting = gateway2.pool.acquire(member.id).then((got) => { acquired = true; return got; });
      await new Promise((resolve) => setTimeout(resolve, 200));
      // 第一个还没放开，第二个一直在等
      expect(acquired).toBe(false);

      // 第一个停下（关库并放开目录锁），第二个马上拿到
      await gateway.pool.unload(member.id);
      const { user, release } = await waiting;
      expect(acquired).toBe(true);
      expect(user.id).toBe(member.id);
      release();
    } finally {
      stopping2.abort();
      await gateway2?.close();
      rmSync(home2, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }, 60_000);
});

describe("Hosted.follower 只借主人的配置用", () => {
  it("follower 启动时不跑版本检查和主人的后台服务，只把主人的插件连上；普通用户照常可用共用模型", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "hob-follower-")));
    mkdirSync(join(home, "web"), { recursive: true });
    writeFileSync(join(home, "web", "index.html"), "<title>Follower</title>");
    const port = PORT_D;
    const base = `http://hob.test:${port}`;
    writeFileSync(join(home, "config.json"), JSON.stringify({
      host: "127.0.0.1",
      port,
      passwordHash: hashPassword("owner-password"),
      cookieSecret: "server-secret",
      apps: { sameOrigin: false, port: false },
      multiUser: { url: base, ownerEmail: "owner@example.com", signUp: "open" },
    }));

    const fake = fakeHosted();
    fake.sharing.models = () => [{ id: "shared/faux-1", ref: "hob-faux/faux-1" }];
    const hosted: Hosted = { ...fake.hosted, follower: true };

    const updateSpy = vi.spyOn(UpdateChecker.prototype, "start");
    const pluginSpy = vi.spyOn(PluginHost.prototype, "start");
    const routinesSpy = vi.spyOn(RoutineScheduler.prototype, "start");
    const proactiveSpy = vi.spyOn(ProactiveService.prototype, "start");
    const backupSpy = vi.spyOn(BackupService.prototype, "start");
    const cleanupSpy = vi.spyOn(CleanupService.prototype, "start");
    const channelsSpy = vi.spyOn(ChannelManager.prototype, "start");
    const feedSpy = vi.spyOn(FeedService.prototype, "start");
    const ideasSpy = vi.spyOn(IdeasService.prototype, "start");

    let server: Awaited<ReturnType<typeof startHob>> | undefined;
    try {
      server = await startHob({
        home,
        port,
        webDir: join(home, "web"),
        sandboxProblem: async () => undefined,
        createPi: (userHome) => new PiHost({
          home: userHome,
          engineDir: join(userHome, "system", "engine"),
          nativeProviders: userHome === home
            ? [fauxProvider({ provider: "hob-faux", models: [{ id: "faux-1", name: "Faux", contextWindow: 200_000 }] }).provider]
            : [],
        }),
        hosted,
      });

      // 主人的版本检查和定时/主动/备份/清理/渠道/动态都没启动
      expect(updateSpy).not.toHaveBeenCalled();
      expect(routinesSpy).not.toHaveBeenCalled();
      expect(proactiveSpy).not.toHaveBeenCalled();
      expect(backupSpy).not.toHaveBeenCalled();
      expect(cleanupSpy).not.toHaveBeenCalled();
      expect(channelsSpy).not.toHaveBeenCalled();
      expect(feedSpy).not.toHaveBeenCalled();
      expect(ideasSpy).not.toHaveBeenCalled();
      // 但主人的插件连上了
      expect(pluginSpy).toHaveBeenCalledTimes(1);

      // 普通用户在 follower 上照常走完整 startRuntime，并且能借用主人的共用模型
      const signed = await ask(port, base, "POST", "/api/auth/sign-up", { body: { email: "member@example.com", password: "member-password" } });
      const modelsRes = await ask(port, base, "GET", "/api/models", { cookie: signed.cookie });
      expect(modelsRes.status).toBe(200);
      expect(modelsRes.text).toContain("shared/faux-1");
      expect(routinesSpy).toHaveBeenCalledTimes(1);
    } finally {
      updateSpy.mockRestore();
      pluginSpy.mockRestore();
      routinesSpy.mockRestore();
      proactiveSpy.mockRestore();
      backupSpy.mockRestore();
      cleanupSpy.mockRestore();
      channelsSpy.mockRestore();
      feedSpy.mockRestore();
      ideasSpy.mockRestore();
      await server?.close();
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }, 60_000);
});
