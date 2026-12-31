// 在 Hob 自己的进程里跑的 MCP 服务（自带密码库、HTTP 接口插件）：两条内存管道接上，插件宿主当它是普通的一个服务。
import { PassThrough } from "node:stream";
import { PipeTransport } from "@earendil-works/pi-mcp";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

export function inProcessTransport(make: () => { connect(transport: Transport): Promise<void>; close(): Promise<void> }): PipeTransport {
  return new PipeTransport({
    open: async ({ onStdout }) => {
      const toServer = new PassThrough(), fromServer = new PassThrough();
      fromServer.on("data", (chunk: Buffer) => onStdout(chunk));
      const server = make(), transport = new StdioServerTransport(toServer, fromServer);
      let closed = false, resolveExited!: () => void;
      const exited = new Promise<void>((resolve) => { resolveExited = resolve; });
      await server.connect(transport);
      const prevOnClose = transport.onclose;
      transport.onclose = () => { prevOnClose?.(); resolveExited(); };
      const shutdown = () => {
        if (closed) return;
        closed = true;
        toServer.end();
        void server.close().catch(() => {}).finally(() => { fromServer.end(); resolveExited(); });
      };
      return { write: (data) => { if (!closed) toServer.write(data); }, closeStdin: shutdown, close: shutdown, exited };
    },
  });
}
