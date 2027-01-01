import { describe, expect, it } from "vitest";
import { connectProvider, nameFor, readConnection } from "../src/provider-connect.ts";
import type { SettingsActionError } from "../src/settings-areas.ts";
import type { ProviderConnect, ProviderConnected } from "../../shared/types.ts";
import { makeHob } from "./helpers.ts";

const model = (released: string, price: number, more: Record<string, unknown> = {}) => ({ limit: { context: 400_000, output: 64_000 }, cost: { input: 1, output: price }, release_date: released, tool_call: true, reasoning: true, modalities: { input: ["text", "image"], output: ["text"] }, ...more });
const FACTS = {
  openai: { models: { "nova-5": model("2026-10-01", 10), "nova-5-max": model("2026-10-01", 24), "nova-5-ultra": model("2026-10-01", 90), "nova-5-mini": model("2026-10-02", 1), "nova-4": model("2025-01-01", 9), "nova-5-legal": model("2026-10-03", 10), "nova-embed": model("2026-10-01", 0.1, { tool_call: false }) } },
};
const list = (...ids: string[]) => Response.json({ data: ids.map((id) => ({ id })) });
const html = () => new Response("<!doctype html><title>Gateway</title>", { headers: { "content-type": "text/html" } });

/** 假服务：routes 的键是完整地址；没写的一律 404。 */
function setup(routes: Record<string, (key: string | null, body: unknown) => Response>) {
  const asked: string[] = [];
  const hob = makeHob({}, { settings: { models: { roster: [], conversation: { ref: "", thinking: "high" }, work: { ref: "", thinking: "medium" } } }, fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init), url = request.url;
    if (url === "https://models.dev/api.json") return Response.json(FACTS);
    asked.push(url);
    const headers = request.headers, key = headers.get("x-api-key") ?? headers.get("x-goog-api-key") ?? headers.get("authorization")?.replace("Bearer ", "") ?? null;
    return routes[url]?.(key, request.method === "POST" ? await request.json() : undefined) ?? new Response("not found", { status: 404 });
  }) as typeof fetch });
  const connect = async (body: ProviderConnect) => {
    try { return { body: (await connectProvider({ runtime: hob.runtime, home: hob.home, releaseSessions: () => hob.runtime.router.releaseSessions() }, body)) as ProviderConnected & { error?: string; code?: string } }; }
    catch (error) { return { body: { error: (error as Error).message, code: (error as SettingsActionError).code } as ProviderConnected & { error?: string; code?: string } }; }
  };
  return { hob, asked, connect, models: () => hob.runtime.settings.settings.models };
}

describe("接一个模型服务", () => {
  it("地址和 Key 怎么贴都认得出来", () => {
    const want = { baseUrl: "https://api.example.com/v1", apiKey: "sk-abcdef123456" };
    expect(readConnection("https://api.example.com/v1", " sk-abcdef123456\n")).toEqual(want);
    expect(readConnection("https://api.example.com/v1 sk-abcdef123456", "")).toEqual(want);
    expect(readConnection("", 'export OPENAI_BASE_URL="https://api.example.com/v1"\nexport OPENAI_API_KEY="sk-abcdef123456"')).toEqual(want);
    expect(readConnection("sk-abcdef123456", "https://api.example.com/v1")).toEqual(want);
    expect(readConnection("api.example.com/v1", "Bearer sk-abcdef123456")).toEqual(want);
    expect(readConnection("192.168.1.8:11434", "")).toEqual({ baseUrl: "http://192.168.1.8:11434", apiKey: "" });
    expect(readConnection("", "c2VjcmV0LWtleQ==")).toEqual({ baseUrl: "", apiKey: "c2VjcmV0LWtleQ==" });
  });

  it("名字从地址里取", () => {
    expect(["https://api.example.com/v1", "https://ai.my-relay.co.uk", "http://192.168.1.8:11434", "http://localhost:8080/v1"].map(nameFor)).toEqual(["Example", "My-relay", "192.168.1.8:11434", "localhost:8080"]);
  });

  it("自己找到路径和协议，去掉不能对话的模型，填好能力，选好默认，再接一家只追加", async () => {
    const one = setup({
      "https://api.example.com/models": html,
      "https://api.example.com/v1/models": (key) => (key === "sk-good-key" ? list("nova-4", "nova-5-mini", "nova-5", "nova-5-max", "nova-5-ultra", "nova-5-legal", "nova-embed", "text-embedding-x", "house-model") : new Response("{}", { status: 401 })),
      "https://claude.example.org/anthropic/v1/models": () => list("house-writer"),
    });
    const first = await one.connect({ baseUrl: "https://api.example.com/v1/chat/completions", apiKey: "sk-good-key" });
    expect(first.body.error).toBeUndefined();
    expect(first.body).toMatchObject({ id: "example", name: "Example", added: 7, conversation: "nova-5" });
    expect(one.models().conversation.ref).toBe("example/nova-5");
    expect(one.models().work.ref).toBe("example/nova-5-max");
    const saved = one.hob.runtime.settings.settings.providers[0]!;
    expect(saved).toMatchObject({ kind: "custom", api: "openai-completions", baseUrl: "https://api.example.com/v1" });
    expect(saved.kind === "custom" && saved.models.find((item) => item.id === "nova-5")).toMatchObject({ input: ["text", "image"], reasoning: true, contextWindow: 400_000, maxTokens: 64_000 });

    const second = await one.connect({ baseUrl: "https://claude.example.org/anthropic", apiKey: "sk-other-key" });
    expect(second.body.error).toBeUndefined();
    expect(second.body).toMatchObject({ id: "example-2", added: 1 });
    expect(second.body.conversation).toBeUndefined();
    expect(one.hob.runtime.settings.settings.providers[1]).toMatchObject({ api: "anthropic-messages", baseUrl: "https://claude.example.org/anthropic" });
    expect(one.models().conversation.ref).toBe("example/nova-5");

    // 同一个地址再接一次是换 Key，不多出一家
    const again = await one.connect({ baseUrl: "https://api.example.com", apiKey: "sk-good-key" });
    expect(again.body).toMatchObject({ id: "example", added: 0 });
    expect(one.hob.runtime.settings.settings.providers).toHaveLength(2);
    one.hob.close();
  });

  it("模型很多时只加最近的一些，其余留在服务商里", async () => {
    const ids = Array.from({ length: 60 }, (_, n) => `house-${n}`);
    const one = setup({ "https://api.example.com/v1/models": () => list(...ids, "nova-5", "nova-5-max") });
    const done = await one.connect({ baseUrl: "https://api.example.com/v1", apiKey: "sk-good-key" });
    expect(done.body.added).toBe(12);
    expect(one.models().roster.map((entry) => entry.ref)).toEqual(expect.arrayContaining(["example/nova-5", "example/nova-5-max"]));
    expect(done.body.view.models.example).toHaveLength(62);
    one.hob.close();
  });

  it("说得清哪里不对：Key 不对、没有列表、连不上、看不出是哪家", async () => {
    const one = setup({ "https://api.example.com/v1/models": () => new Response("{}", { status: 401 }), "https://down.example.com/v1/models": () => { throw new Error("ECONNREFUSED"); } });
    expect((await one.connect({ baseUrl: "https://api.example.com/v1", apiKey: "sk-bad-key" })).body).toMatchObject({ code: "auth", error: "API Key 无效，请检查后重新填写。" });
    expect((await one.connect({ baseUrl: "https://bare.example.com/v1", apiKey: "sk-good-key" })).body.code).toBe("needs_models");
    expect((await one.connect({ baseUrl: "https://down.example.com/v1", apiKey: "sk-good-key" })).body.code).toBe("network");
    expect((await one.connect({ apiKey: "sk-1234567890abcdef" })).body.code).toBe("needs_provider");
    // 看不出是哪家的 Key 没有发给任何人
    expect(one.asked.every((url) => url.includes("example.com"))).toBe(true);
    expect(one.hob.runtime.settings.settings.providers).toEqual([]);
    one.hob.close();
  });

  it("填的是官方地址、或者 Key 看得出是哪家，就当内置的接", async () => {
    const one = setup({ "https://api.openai.com/v1/models": (key) => (key === "sk-proj-good" ? list("gpt-5", "gpt-5-mini") : new Response("{}", { status: 401 })) });
    expect((await one.connect({ apiKey: "sk-proj-bad" })).body.code).toBe("auth");
    const done = await one.connect({ baseUrl: "https://api.openai.com", apiKey: "sk-proj-good" });
    expect(done.body.error).toBeUndefined();
    expect(done.body).toMatchObject({ id: "openai", name: "OpenAI" });
    // 只加这个 Key 用得了的
    expect(one.models().roster.map((entry) => entry.ref).sort()).toEqual(["openai/gpt-5", "openai/gpt-5-mini"]);
    one.hob.close();
  });
});
