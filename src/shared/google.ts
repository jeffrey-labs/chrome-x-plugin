const GOOGLE_TRANSLATE_ENDPOINT = "https://translate.googleapis.com/translate_a/single";

export function googleTranslateUrl(text: string, targetLanguage = "zh-CN"): string {
  const url = new URL(GOOGLE_TRANSLATE_ENDPOINT);
  url.search = new URLSearchParams({
    client: "gtx",
    sl: "auto",
    tl: targetLanguage,
    dt: "t",
    q: text
  }).toString();
  return url.toString();
}

export function parseGoogleTranslation(value: unknown): string {
  if (!Array.isArray(value) || !Array.isArray(value[0])) {
    throw new Error("谷歌翻译返回了无法识别的内容");
  }
  const translation = value[0]
    .map((segment: unknown) =>
      Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : ""
    )
    .join("")
    .trim();
  if (!translation) throw new Error("谷歌翻译未返回译文");
  return translation;
}
