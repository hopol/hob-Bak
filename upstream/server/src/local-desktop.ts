// 本机浏览器：没有部署云桌面时，用这台电脑上的 Chrome、Edge 当云桌面。跑的是 desktop/desktopd 的浏览器模式，
// 只听 127.0.0.1；第一次用到才启动，Hob 停了它跟着停（IPC 断开就退出，浏览器一起关）。
import { fork, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { t } from "../../shared/i18n.ts";
import { DESKTOP_DIR } from "./sandbox/wire.ts";
import { readSecrets, writeSecret } from "./secrets.ts";

const PROGRAM = fileURLToPath(new URL("../../desktop/desktopd/server.mjs", import.meta.url));
const TOKEN = "desktop:own";
const START_MS = 20_000;
const STOP_MS = 10_000;

export const localDesktopDir = (home: string): string => join(resolve(home), DESKTOP_DIR);

export class LocalDesktop {
  readonly token: string;
  private server?: Server;
  private child?: ChildProcess;
  private starting?: Promise<number>;
  private port?: number;

  constructor(private readonly home: string, private readonly options: () => { browser?: string; timezone: string; lang?: string }) {
    let token = readSecrets(home)[TOKEN];
    if (!token) writeSecret(home, TOKEN, token = randomBytes(32).toString("base64url"));
    this.token = token;
  }

  /** 先占一个地址：有连接来再把浏览器服务叫起来 */
  async listen(): Promise<void> {
    const server = createServer((socket) => {
      socket.on("error", () => socket.destroy());
      this.start().then((port) => {
        if (socket.destroyed) return;
        const inner = connect(port, "127.0.0.1");
        inner.on("error", () => socket.destroy()).on("close", () => socket.destroySoon());
        socket.on("close", () => inner.destroy());
        socket.pipe(inner).pipe(socket);
      }, () => socket.destroy());
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    server.unref();
    this.server = server;
  }

  get url(): string { return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`; }
  /** 只盯着看：没在跑就没有，不为它启动 */
  get watchUrl(): string {
    if (!this.port) throw new Error(t("云桌面未运行。"));
    return `http://127.0.0.1:${this.port}`;
  }

  async wake(): Promise<void> { await this.start(); }

  async state(): Promise<{ open: boolean; starting: boolean }> { return { open: this.port !== undefined, starting: this.starting !== undefined && this.port === undefined }; }

  private start(): Promise<number> {
    return this.starting ??= this.launch().catch((error) => { this.starting = undefined; throw error; });
  }

  private async launch(): Promise<number> {
    const { browser, timezone, lang } = this.options();
    if (!browser) throw new Error(t("未找到可用的浏览器。"));
    const data = localDesktopDir(this.home);
    mkdirSync(data, { recursive: true, mode: 0o700 });
    const child = fork(PROGRAM, [], {
      cwd: data, execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true,
      env: { ...process.env, DESKTOP_MODE: "browser", DESKTOP_DATA: data, DESKTOP_TOKEN: this.token, DESKTOP_BROWSER: browser, DESKTOP_LANG: lang ?? "zh-CN", TZ: timezone },
    } as Parameters<typeof fork>[2]);
    this.child = child;
    let said = "";
    child.stderr!.on("data", (chunk: Buffer) => { said = (said + chunk.toString("utf8")).slice(-2000); });
    child.once("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = this.starting = this.port = undefined;
      if (code) console.error(`本机浏览器服务退出了（${signal ?? code}）：${said.trim()}`);
    });
    // 它不该拦着 Hob 退出
    child.unref();
    child.channel?.unref();
    (child.stderr as unknown as { unref?(): void }).unref?.();
    try {
      const [{ port }] = await Promise.race([
        once(child, "message", { signal: AbortSignal.timeout(START_MS) }) as Promise<[{ port: number }]>,
        once(child, "exit").then(() => { throw new Error(said.trim().split("\n").at(-1) || "exit"); }),
      ]);
      return this.port = port;
    } catch (error) {
      child.kill("SIGKILL");
      throw new Error(t("浏览器服务启动失败：{reason}", { reason: error instanceof Error ? error.message : String(error) }), { cause: error });
    }
  }

  async stop(): Promise<void> {
    const { child } = this;
    if (!child || child.exitCode !== null) return;
    const gone = once(child, "exit");
    const late = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
    this.leave(child);
    await gone;
    clearTimeout(late);
  }

  close(): void {
    this.server?.close();
    if (this.child) this.leave(this.child);
  }

  private leave(child: ChildProcess): void {
    this.child = this.starting = this.port = undefined;
    if (child.connected) child.disconnect();
  }
}
