import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { currentLocale, t, tIn } from "../../../shared/i18n.ts";
import { answeredByAssistant, LOGIN_SAVE, optionalFields } from "../../../shared/cards.ts";
import type { CardActionRequest, CardElement, CardRecord } from "../../../shared/types.ts";
import {
  CardView as BaseCardView,
  DEFAULT_CARD_MESSAGES,
  SHARE_COLORS,
  ZH_CARD_MESSAGES,
  type CardActionOutcome,
  type CardMarkdownProps,
  type CardValuesOutcome,
} from "simple-intelligent-ui/react";
import { cardElementChildren, cardIsQuickChoice } from "simple-intelligent-ui";
import { answerCard, cardPassword, openEmbeddedImage, saveCardValues } from "../store.ts";
import { ApiError } from "../api.ts";
import { appUrl } from "../base-url.ts";
import { Markdown } from "./Markdown.tsx";
import { plainLongLabels } from "../card-item.ts";
import { fitWide } from "../fit-wide.ts";
import { isNarrow } from "../theme.ts";
import { Icon, isIconName } from "../icons.tsx";
import { AppEnvCard, AppInstallCard } from "./AppActionCards.tsx";
import { SetupCard } from "./SetupCards.tsx";

export { SHARE_COLORS };

function hasPassword(card: CardRecord["card"]): boolean {
  const visit = (elements: readonly CardElement[]): boolean =>
    elements.some((element) => (element.tag === "input" && element.input_type === "password") || visit(cardElementChildren(element)));
  return visit(card.body.elements);
}

/** 来源行的插件图标：用插件自己声明的图标（plugin.json 的 extensions.com.hob.plugins.icon），取不到就退回通用的插件图标。 */
function PluginIcon({ pluginId }: { pluginId: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Icon name="plugin" size={16} />;
  return <img src={appUrl(`api/plugins/${encodeURIComponent(pluginId)}/icon`)} alt="" width={16} height={16} onError={() => setFailed(true)} />;
}

/**
 * 存值、按按钮失败时给用户看的一句话：说清是哪一类，不把服务端给模型的报错原文搬过来。
 * 卡片已经交过（409）要讲明白：卡已经交了，刚才那一下没算上。
 */
function cardFailureText(error: unknown, action: "save" | "submit"): { message: string; final: boolean } {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 409 && error instanceof ApiError && error.body?.code === "version_conflict") {
    return {
      message: t("卡片内容已被其他设备更新，已合并最新内容，请确认后再提交"),
      final: true,
    };
  }
  if (status === 409) {
    return {
      message: action === "save" ? t("卡片已提交，刚才的修改未保存") : t("卡片已提交，此次操作未提交"),
      final: true,
    };
  }
  const reason = status === 0 ? t("网络断了") : status >= 500 ? t("Hob 内部错误") : t("服务端未接受此次修改");
  return { message: action === "save" ? t("保存失败：{reason}", { reason }) : t("提交失败：{reason}", { reason }), final: false };
}

function renderHobMarkdown({ text, className, inline }: CardMarkdownProps) {
  return <Markdown className={className} text={text} inline={inline} />;
}

function renderHobIcon(name: string, props: { size: number; w?: number; className?: string }) {
  if (!isIconName(name)) return null;
  return <Icon name={name} size={props.size} w={props.w} className={props.className} />;
}

export function CardView({
  record,
  fresh,
  itemId,
  onSubmit,
  bare = false,
  readOnly = false,
  skeleton = false,
  className = "",
}: {
  record: CardRecord;
  fresh: boolean;
  itemId?: string;
  onSubmit?: (request: CardActionRequest) => Promise<void> | void;
  bare?: boolean;
  /** 只展示、不能操作（回复正文里没建记录的卡片） */
  readOnly?: boolean;
  /** 回复还在写：标题没出来前显示骨架 */
  skeleton?: boolean;
  className?: string;
}) {
  if (record.appInstall) {
    return (
      <AppInstallCard
        record={record}
        fresh={fresh}
        itemId={itemId}
        onSubmit={onSubmit}
        bare={bare}
        readOnly={readOnly}
        className={className}
      />
    );
  }
  if (record.appEnv) {
    return (
      <AppEnvCard
        record={record}
        fresh={fresh}
        itemId={itemId}
        onSubmit={onSubmit}
        bare={bare}
        readOnly={readOnly}
        className={className}
      />
    );
  }

  if (record.setup) return <SetupCard record={record} fresh={fresh} itemId={itemId} bare={bare} readOnly={readOnly} className={className} />;

  // 保存登录的卡：密码不在卡片记录里，打开时单独取；同一个账号又登录了一次会换版本，重新取
  const wantsPassword = record.confirm?.action === LOGIN_SAVE && record.status === "open" && !readOnly;
  const [password, setPassword] = useState("");
  useEffect(() => {
    if (!wantsPassword) return;
    let left = false;
    cardPassword(record.id).then((found) => { if (!left) setPassword(found); }, () => {});
    return () => { left = true; };
  }, [wantsPassword, record.id, record.version]);

  const plugin = record.owner.type === "plugin";
  const isSecretCard = Boolean(record.secret);
  const isAssistantCard = !plugin && !isSecretCard;
  const assistantMode = isAssistantCard && !onSubmit;

  // 0.2.2 在冲突合并的 React 更新生效前就可能冲刷旧草稿，保护这一轮被远端覆盖的字段。
  const conflicted = useRef<Set<string> | undefined>(undefined);
  const handleValuesChange = useCallback(async (delta: Record<string, unknown>, options?: { keepalive?: boolean }): Promise<CardValuesOutcome> => {
    if (conflicted.current) {
      delta = Object.fromEntries(Object.entries(delta).filter(([key]) => !conflicted.current!.has(key)));
      if (!Object.keys(delta).length) return { ok: true };
    }
    const result = await saveCardValues(record.id, delta, options);
    if (result.ok) return { ok: true };
    const failure = cardFailureText(result.error, "save");
    return { ok: false, message: failure.message, final: failure.final };
  }, [record.id]);

  const handleAction = useCallback(async (request: CardActionRequest): Promise<CardActionOutcome> => {
    if (onSubmit) {
      await onSubmit(request);
      return { ok: true };
    }
    const result = await answerCard(record.id, request);
    if (result.ok) return { ok: true };
    const conflictRecord =
      result.error instanceof ApiError &&
      result.error.status === 409 &&
      result.error.body?.code === "version_conflict" &&
      result.error.body.card &&
      typeof result.error.body.card === "object"
        ? (result.error.body.card as CardRecord)
        : undefined;
    if (conflictRecord) {
      const latest = conflictRecord;
      conflicted.current = new Set(Object.keys(latest.values ?? {}).filter(key =>
        latest.values?.[key] !== record.values?.[key] || latest.valuesEditedAt?.[key] === latest.valuesUpdatedAt));
      setTimeout(() => { conflicted.current = undefined; }, 0);
    }
    const failure = cardFailureText(result.error, "submit");
    return { ok: false, message: failure.message, final: failure.final, conflictRecord };
  }, [record, onSubmit]);

  const sourceHeader = plugin ? (
    <div className="hc-source">
      <PluginIcon pluginId={record.owner.type === "plugin" ? record.owner.pluginId : ""} />
      {record.plugin?.pluginName ?? (record.owner.type === "plugin" ? record.owner.pluginId : tIn("来源", "插件"))}
      {hasPassword(record.card) ? (
        <span className="hc-lock">
          <Icon name="lock" size={16} />
          {t("填写的内容只交给 {plugin}", { plugin: record.plugin?.pluginName ?? t("插件") })}
        </span>
      ) : null}
    </div>
  ) : isSecretCard ? (
    <div className="hc-source">
      <Icon name="key" size={16} />
      {t("Hob · 设置密钥")}
      <span className="hc-lock">
        <Icon name="lock" size={16} />
        {t("内容只保存到本机，助手看不到")}
      </span>
    </div>
  ) : null;

  const mergedClassName = [
    "b",
    "q",
    plugin ? "hc-plugin" : "",
    bare && fresh ? "enter" : "",
    className,
  ].filter(Boolean).join(" ");

  const unavailable = record.status === "open" ? record.feedback?.unavailable : undefined;
  const narrow = typeof window !== "undefined" && isNarrow();
  const open = record.status === "open";
  const card = useMemo(() => {
    const base = answeredByAssistant(record) ? optionalFields(record.card, open && !cardIsQuickChoice(record.card)) : record.card;
    return narrow ? plainLongLabels(base) : base;
  }, [record.card, narrow, open]);
  const shown = { ...record, card, ...(wantsPassword && password ? { values: { ...record.values, password } } : {}) };
  // 答完以后没有内容可看的（保存登录、密钥）收成一行灰字，和「在浏览器打开」做完以后一样
  if (record.status === "done" && record.result && record.card.header?.title && !record.card.body.elements.length) return (
    <div className={`b q qhandoff qhandoff-done${fresh ? " enter" : ""}`} data-item-id={bare ? undefined : itemId}>
      <Icon name={record.result.action.kind === "cancel" ? "close" : "check"} size={14} />
      <span className="qhandoff-done-state">{record.result.buttonText}</span>
      <span className="qhandoff-done-text">{[record.card.header.title, record.card.header.subtitle].filter(Boolean).join(" · ")}</span>
    </div>
  );
  const body = (
    <BaseCardView
      key={password}
      record={unavailable ? { ...shown, feedback: { ...record.feedback, unavailable: undefined } } : shown}
      disabledReason={unavailable}
      formulas
      imagePolicy="auto"
      onOpenImage={({ trigger }) => {
        const img = trigger.querySelector("img");
        if (img) openEmbeddedImage(img);
      }}
      classNames={{ root: "hob-card" }}
      mode={assistantMode ? "assistant" : "form"}
      keepSubmitOnDone={isSecretCard || assistantMode}
      includeVersion={assistantMode}
      readOnly={readOnly}
      skeleton={skeleton}
      className={mergedClassName}
      sourceHeader={sourceHeader}
      hiddenExtraFieldKeys={isSecretCard && record.secret?.label ? [record.secret.label] : undefined}
      onValuesChange={assistantMode ? handleValuesChange : undefined}
      onAction={handleAction}
      renderMarkdown={renderHobMarkdown}
      markdownBadges
      renderIcon={renderHobIcon}
      messages={currentLocale() === "en" ? DEFAULT_CARD_MESSAGES : ZH_CARD_MESSAGES}
    />
  );

  if (bare) return body;
  return <div ref={fitWide} className={`hov${fresh ? " enter" : ""}`} data-item-id={itemId}>{body}</div>;
}
