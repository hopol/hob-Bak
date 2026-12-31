// 手机上卡片条目的标签。短的是状态（已定、待回复），留在标题右边；长的是一句话，和说明合成一段，不另占一种样式。

/** 六个汉字宽以内算短 */
const isLong = (text: string) => [...text].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e7f ? 2 : 1), 0) > 12;

/** 标签长：返回合成好的说明；标签短，或者里面有还没算出来的公式：不返回，照旧画标签 */
export function labelInText(label: unknown, text: unknown): string | undefined {
  if (typeof label !== "string" || label.includes("{") || !isLong(label)) return undefined;
  if (typeof text !== "string" || !text.trim()) return label;
  if (/[。！？.!?：:；;]$/.test(label)) return `${label} ${text}`;
  return /[\u2e80-\uffef]/.test(label) ? `${label}。${text}` : `${label}. ${text}`;
}

/** 整张卡里的条目都这样排，折叠、分栏里的也算 */
export function plainLongLabels<T>(value: T): T {
  if (Array.isArray(value)) return value.map(plainLongLabels) as T;
  if (!value || typeof value !== "object") return value;
  const next = Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, plainLongLabels(inner)])) as Record<string, any>;
  if (next.tag !== "item") return next as T;
  const description = labelInText(next.badge?.text, next.description);
  if (description) { next.description = description; delete next.badge; }
  return next as T;
}
