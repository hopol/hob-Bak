import { WebSocket, WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { HobRuntime } from "./runtime.ts";
import { sessionToken, validCookie } from "./auth/cookie.ts";

const HEARTBEAT_MS = 25_000;

export interface UpgradeEndpoint {
  handle: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  close: () => void;
}

export function createEventsUpgrade(runtime: HobRuntime): UpgradeEndpoint {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const handle = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pendingError = () => undefined;
    socket.on("error", pendingError);
    const reject = (status: string) => { socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    const requestUrl = new URL(req.url ?? "/", "http://localhost");
    const token = sessionToken(req.headers.cookie, req.headers.authorization);
    if (!validCookie(runtime.config, token)) return reject("401 Unauthorized");
    const origin = req.headers.origin;
    const forwardedHeader = req.headers["x-forwarded-host"];
    const forwardedHost = (Array.isArray(forwardedHeader) ? forwardedHeader[0] : forwardedHeader)?.split(",")[0].trim();
    try { if (origin && ![req.headers.host, forwardedHost].includes(new URL(origin).host)) return reject("403 Forbidden"); }
    catch { return reject("403 Forbidden"); }
    const clientId = requestUrl.searchParams.get("clientId") ?? "";
    wss.handleUpgrade(req, socket, head, (ws) => {
      socket.off("error", pendingError);
      const detach = runtime.push.attachClient(clientId);
      const unsubscribe = runtime.events.attach(requestUrl.searchParams.get("since"), (data) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(data, () => undefined);
      });
      // 页面问一声还通不通：路上断了浏览器自己察觉不到，靠有没有回音判断
      ws.on("message", () => ws.send('{"type":"pong"}', () => undefined));
      let alive = true;
      ws.on("pong", () => { alive = true; });
      const heartbeat = setInterval(() => {
        // 改过密码以后，别的设备已经连着的也要断开
        if (!alive || !validCookie(runtime.config, token)) { ws.terminate(); return; }
        alive = false;
        ws.ping();
      }, HEARTBEAT_MS);
      heartbeat.unref?.();
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        clearInterval(heartbeat);
        unsubscribe();
        detach();
      };
      ws.on("close", cleanup);
      ws.on("error", () => ws.close());
    });
  };
  return {
    handle,
    close: () => { for (const client of wss.clients) client.terminate(); wss.close(); },
  };
}
