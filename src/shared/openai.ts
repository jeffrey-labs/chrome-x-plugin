export function parseTranslationResponse(value: unknown): string {
  const content = (value as {
    choices?: Array<{ message?: { content?: unknown } }>;
  })?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("翻译接口返回了无法识别的内容");
  }
  return content.trim();
}
