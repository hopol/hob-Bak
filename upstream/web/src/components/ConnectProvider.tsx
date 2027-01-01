// 添加服务商：一页，选一家或自己填地址，贴上 Key，点「连接」。用什么协议、有哪些模型、默认用哪个，都由服务器认好。
import { useRef, useState, type FormEvent } from "react";
import { t } from "../../../shared/i18n.ts";
import { KEY_PAGES, rankProviders } from "../../../shared/popular-providers.ts";
import type { ProviderConnected, ProvidersView } from "../../../shared/types.ts";
import { BrandIcon, providerBrand } from "../brand-icons.tsx";
import { Icon } from "../icons.tsx";
import { connectProvider } from "../store.ts";

export function connectedText(done: ProviderConnected): string {
  if (done.conversation) return t("已连接 {name}，默认使用 {model}", { name: done.name, model: done.conversation });
  return done.added ? t("已连接 {name}，新增 {n} 个可用模型", { name: done.name, n: done.added }) : t("已连接 {name}", { name: done.name });
}

export function ConnectProvider({ view, onDone, onManual }: { view: ProvidersView; onDone: (done: ProviderConnected) => void; onManual: () => void }) {
  const [id, setId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState("");
  const [asking, setAsking] = useState(false);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyBox = useRef<HTMLInputElement>(null);
  const { list, popular } = rankProviders(view.builtin.filter((item) => item.supportsApiKey !== false && !view.providers.some((provider) => provider.id === item.id)));
  const ready = id ? apiKey.trim() : (baseUrl.trim() || apiKey.trim()) && (!asking || models.trim());
  const pick = (next: string) => { setId(next); setError(null); setAsking(false); if (next) keyBox.current?.focus(); };

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    const result = await connectProvider({ ...(id ? { id } : { baseUrl }), apiKey, ...(asking ? { models: models.split(/[\s,，;；]+/).filter(Boolean) } : {}) });
    setBusy(false);
    if (result.ok) return onDone(result.done);
    setError(result.error);
    if (result.code === "needs_models") setAsking(true);
  };

  return (
    <form className="connect-provider" onSubmit={(event) => void connect(event)}>
      <div className="vendor-grid" role="radiogroup" aria-label={t("服务商")}>
        <button type="button" role="radio" aria-checked={!id} onClick={() => pick("")}><span className="brand-icon"><Icon name="globe" size={17} /></span><span>{t("自定义地址")}</span></button>
        {(all ? list : list.slice(0, popular)).map((item) => (
          <button type="button" role="radio" aria-checked={id === item.id} key={item.id} onClick={() => pick(item.id)}><BrandIcon brand={providerBrand(item.id, item.name)} /><span>{item.name}</span></button>
        ))}
        {!all && list.length > popular ? <button type="button" className="more" onClick={() => setAll(true)}><span className="brand-icon"><Icon name="more" size={17} /></span><span>{t("更多")}</span></button> : null}
      </div>
      <div className="formcard">
        {id ? null : <>
          <label className="lbl sub" htmlFor="connect-url">{t("服务地址")}</label>
          <div className="field"><input id="connect-url" autoComplete="off" autoCapitalize="none" spellCheck={false} value={baseUrl} placeholder="https://api.example.com/v1" disabled={busy} onChange={(e) => setBaseUrl(e.target.value)} /></div>
        </>}
        <div className="lblrow"><label className="lbl sub" htmlFor="connect-key">API Key</label>{KEY_PAGES[id] ? <a href={KEY_PAGES[id]} target="_blank" rel="noreferrer">{t("获取 Key")}<Icon name="out" size={13} /></a> : null}</div>
        <div className="field"><input id="connect-key" ref={keyBox} autoComplete="off" autoCapitalize="none" spellCheck={false} value={apiKey} placeholder="sk-…" disabled={busy} onChange={(e) => setApiKey(e.target.value)} /></div>
        {asking ? <>
          <label className="lbl sub" htmlFor="connect-models">{t("模型 ID")}</label>
          <div className="field"><input id="connect-models" autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} value={models} placeholder={t("多个用逗号分隔")} disabled={busy} onChange={(e) => setModels(e.target.value)} /></div>
        </> : null}
        {error ? <div className="badline" role="alert">{error}</div> : null}
        <button type="submit" className="hob-btn hob-btn-primary connect-go" disabled={busy || !ready}>{busy ? t("正在连接…") : t("立即连接")}</button>
      </div>
      {id ? null : <button type="button" className="connect-manual" onClick={onManual}>{t("手动设置协议和模型")}</button>}
    </form>
  );
}
