const PRIMARY_SELECTORS = [
  '[data-testid="captionContainer"] [data-testid="captionText"]',
  '[data-testid="captionText"]'
];

const FALLBACK_SELECTORS = [
  '[data-testid="captionContainer"] [aria-live]',
  '[data-testid="captionContainer"][role="log"] > *',
  '[aria-label*="caption" i][aria-live] > *',
  '[aria-label*="字幕"][aria-live] > *'
];

const SPACE_ROOT_SELECTORS = [
  '[data-testid="sheetDialog"]',
  '[data-testid="spaceSpeakers"]',
  '[data-testid="Space"]',
  '[role="dialog"]'
];

const SPACE_CONTEXT_SELECTORS = [
  '[data-testid="captionContainer"]',
  '[data-testid="captionText"]',
  '[data-testid="spaceSpeakers"]',
  '[data-testid="Space"]',
  '[data-testid="SpaceBar"]',
  '[data-testid="SpaceDock"]',
  '[data-testid*="showCaption" i]',
  '[data-testid*="hideCaption" i]',
  '[data-testid*="Caption" i]',
  '[aria-label*="caption" i]',
  '[aria-label*="字幕"]',
  '[aria-label*="Hide caption" i]',
  '[aria-label*="Show caption" i]'
].join(", ");

const SPACE_LIVE_SELECTORS = [
  '[aria-live]:not(button):not([role="button"])',
  '[role="log"]'
];

const CAPTION_CONTROL = /toggle|control|showcaption|hidecaption/;
const ROLE_OR_HANDLE = /^(?:host|co-host|cohost|speaker|listener|you|主持人|联合主持人|发言人|演讲者|听众|你|@\w+)$/i;

const PARTICIPANT_AVATAR_SELECTOR = '[data-testid^="UserAvatar-Container-"]';

export const PROFILE_SELECTORS = [
  '[data-testid="HoverCard"]',
  '[data-testid="UserCell"]',
  '[data-testid="UserDescription"]',
  '[data-testid="UserName"]',
  '[data-testid="UserProfileHeader_Items"]'
].join(", ");

const NON_CAPTION_SELECTORS = [
  "article",
  "nav",
  "header",
  "button",
  '[role="button"]',
  "a",
  '[data-testid="tweet"]',
  "#x-spaces-translator-root",
  PROFILE_SELECTORS
].join(", ");

export function normalizeCaption(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function isSpaceContext(pathname: string, root: ParentNode = document): boolean {
  return /^\/i\/(?:spaces|broadcasts)\/[^/]+/.test(pathname) ||
    Boolean(root.querySelector(SPACE_CONTEXT_SELECTORS));
}

export function isCaptionChrome(text: string): boolean {
  const cleaned = normalizeCaption(text);
  if (!cleaned) return true;
  if (isSystemCaption(cleaned)) return true;
  if (/^(?:cc|closed captions?|(?:show|hide) captions?)$/i.test(cleaned)) return true;
  const remainder = normalizeCaption(cleaned.replace(
    /(?:show|hide|enable|disable|turn on|turn off)\s+(?:closed\s+)?captions?|\bclosed captions?\b|(?:显示|隐藏|开启|关闭)字幕|字幕を(?:表示|非表示)|キャプションを(?:表示|非表示)/gi,
    " "
  ));
  return remainder.length === 0 || ROLE_OR_HANDLE.test(remainder);
}

const HANDLE_CAPTION_PREFIX = /^@([A-Za-z0-9_]{1,30})\s*[:：]\s*/;
const HANDLE_CAPTION_SPLIT = /(?=@[A-Za-z0-9_]{1,30}\s*[:：])/;
const MIC_CAPTION_SPLIT = /\s+[🎤🎙️]\s+/u;

export interface ParsedLiveCaption {
  handle?: string;
  name?: string;
  speech: string;
}

export function isSystemCaption(text: string): boolean {
  return /host is recording this (?:space|broadcast)|everyone that speaks will be included|(?:主持人)?正在录制这个空间/i
    .test(normalizeCaption(text));
}

export function splitLiveCaptionBlocks(text: string): string[] {
  const cleaned = normalizeCaption(text);
  if (!cleaned) return [];
  const parts = cleaned.split(HANDLE_CAPTION_SPLIT).map((part) => part.trim()).filter(Boolean);
  return parts.length ? parts : [cleaned];
}

export function parseLiveCaption(text: string): ParsedLiveCaption {
  let rest = normalizeCaption(text);
  let handle: string | undefined;
  let name: string | undefined;
  const prefixed = rest.match(HANDLE_CAPTION_PREFIX);
  if (prefixed) {
    handle = prefixed[1];
    rest = rest.slice(prefixed[0].length).trim();
  }
  const micParts = rest.split(MIC_CAPTION_SPLIT);
  if (micParts.length >= 2) {
    const maybeName = normalizeCaption(micParts[0]);
    const speech = normalizeCaption(micParts.slice(1).join(" "));
    if (maybeName && maybeName.length <= 50 && maybeName.split(" ").length <= 6) {
      name = maybeName;
      rest = speech;
    }
  }
  const named = rest.match(/^([^@🎤🎙️]{1,50})[:：]\s+(.+)$/);
  if (named && named[1].split(" ").length <= 6) {
    name = name ?? named[1].trim();
    rest = named[2].trim();
  }
  return { handle, name, speech: rest };
}

function captionSpeeches(raw: string): string[] {
  const seen = new Set<string>();
  const speeches: string[] = [];
  for (const block of splitLiveCaptionBlocks(raw)) {
    if (isSystemCaption(block) || isCaptionChrome(block)) continue;
    const speech = parseLiveCaption(block).speech;
    if (!speech || speech.length < 2 || isSystemCaption(speech) || isCaptionChrome(speech)) continue;
    if (seen.has(speech)) continue;
    seen.add(speech);
    speeches.push(speech);
  }
  return speeches;
}

function expandCaptionCandidates(candidates: CaptionCandidate[]): CaptionCandidate[] {
  return candidates.flatMap(({ text, element }) =>
    captionSpeeches(text).map((speech) => ({ text: speech, element }))
  );
}

function minimumMutationLength(element: Element): number {
  return element.closest(SPACE_ROOT_SELECTORS.join(", ")) ? 2 : 20;
}

function isCaptionControl(element: Element): boolean {
  const testId = (element.getAttribute("data-testid") ?? "").replace(/[^a-z]/gi, "").toLowerCase();
  return Boolean(element.closest("button, [role='button']")) || CAPTION_CONTROL.test(testId);
}

function looksLikeSpeech(text: string): boolean {
  const cleaned = normalizeCaption(text);
  if (cleaned.length < 2 || cleaned.length > 1000) return false;
  if (ROLE_OR_HANDLE.test(cleaned) || isCaptionChrome(cleaned)) return false;
  return cleaned.length >= 20 ||
    cleaned.split(" ").length >= 4 ||
    (/[\u3040-\u30ff\u3400-\u9fff]/.test(cleaned) && cleaned.length >= 8);
}

function handleFromAvatar(avatar: Element): string {
  return (avatar.getAttribute("data-testid") ?? "").replace("UserAvatar-Container-", "").trim();
}

function tileIdentitySet(tile: Element, caption: Element): Set<string> {
  const values = new Set<string>();
  const avatar = tile.querySelector(PARTICIPANT_AVATAR_SELECTOR);
  const handle = avatar ? handleFromAvatar(avatar) : "";
  if (handle) {
    values.add(handle.toLowerCase());
    values.add(`@${handle}`.toLowerCase());
  }
  const leaves = [...tile.querySelectorAll("*")]
    .filter((node) =>
      node.children.length === 0 &&
      node !== caption &&
      !caption.contains(node)
    )
    .map((node) => normalizeCaption(node.textContent ?? ""))
    .filter(Boolean);
  for (const leaf of leaves) {
    if (ROLE_OR_HANDLE.test(leaf) || leaf.startsWith("@")) values.add(leaf.toLowerCase());
  }
  const name = leaves.find((leaf) =>
    !leaf.startsWith("@") &&
    !ROLE_OR_HANDLE.test(leaf) &&
    leaf.length <= 50 &&
    leaf.split(" ").length <= 4
  );
  if (name) values.add(name.toLowerCase());
  return values;
}

function isProbablyDisplayName(text: string): boolean {
  const cleaned = normalizeCaption(text);
  const words = cleaned.split(" ").filter(Boolean);
  return words.length > 0 &&
    words.length <= 3 &&
    cleaned.length <= 40 &&
    !looksLikeSpeech(cleaned) &&
    !/[\u3040-\u30ff\u3400-\u9fff]/.test(cleaned) &&
    !/[.!?。！？]/.test(cleaned);
}

function isIdentityCaption(text: string, identity: Set<string>): boolean {
  const cleaned = normalizeCaption(text);
  if (!cleaned || ROLE_OR_HANDLE.test(cleaned) || isCaptionChrome(cleaned)) return true;
  if (identity.has(cleaned.toLowerCase())) return true;
  const leftover = cleaned.split(" ").filter((token) =>
    !ROLE_OR_HANDLE.test(token) &&
    !token.startsWith("@") &&
    !identity.has(token.toLowerCase())
  );
  if (leftover.length === 0) return true;
  if (identity.size === 0) return false;
  const leftoverText = leftover.join(" ");
  const names = [...identity].filter((value) =>
    !value.startsWith("@") &&
    !ROLE_OR_HANDLE.test(value) &&
    !value.includes("_")
  );
  if (names.includes(cleaned.toLowerCase()) || names.includes(leftoverText.toLowerCase())) {
    return true;
  }
  if (names.some((name) => name !== leftoverText.toLowerCase() && name !== cleaned.toLowerCase())) {
    return false;
  }
  return isProbablyDisplayName(cleaned) || isProbablyDisplayName(leftoverText);
}

function isSpokenCaption(text: string, identity: Set<string> = new Set<string>()): boolean {
  const cleaned = normalizeCaption(text);
  if (cleaned.length < 2 || cleaned.length > 1000) return false;
  return !isIdentityCaption(cleaned, identity);
}

function nearestSpeakerTile(element: Element): Element | null {
  for (let current: Element | null = element, depth = 0; current && depth < 5;
    current = current.parentElement, depth += 1) {
    const avatar = current.matches(PARTICIPANT_AVATAR_SELECTOR)
      ? current
      : current.querySelector(PARTICIPANT_AVATAR_SELECTOR);
    if (avatar && !avatar.closest(`${PROFILE_SELECTORS}, #x-spaces-translator-root`)) {
      return captionTile(avatar);
    }
  }
  return null;
}

function isCaptionLikeText(text: string): boolean {
  const cleaned = normalizeCaption(text);
  if (cleaned.length < 2 || cleaned.length > 1000) return false;
  if (isCaptionChrome(cleaned) || ROLE_OR_HANDLE.test(cleaned)) return false;
  return looksLikeSpeech(cleaned) || HANDLE_CAPTION_PREFIX.test(cleaned);
}

function speechElementFrom(element: Element): Element | null {
  const usable: Element[] = [];
  for (const candidate of [element, ...element.querySelectorAll("div[dir], span[dir], p, span")]) {
    if (candidate.matches(PARTICIPANT_AVATAR_SELECTOR) ||
      candidate.querySelector(PARTICIPANT_AVATAR_SELECTOR) ||
      isCaptionControl(candidate)) continue;
    if (!isCaptionLikeText(normalizeCaption(candidate.textContent ?? ""))) continue;
    usable.push(candidate);
  }
  const leaves = usable.filter((candidate) =>
    !usable.some((other) => other !== candidate && candidate.contains(other))
  );
  return leaves.at(-1) ?? usable.at(-1) ?? null;
}

function isElementNode(value: Node | null): value is Element {
  return Boolean(value && value.nodeType === 1);
}

function mutationCaptionCandidate(node: Node): Element | null {
  let element = node.nodeType === 3
    ? node.parentElement
    : isElementNode(node) ? node : null;

  for (let depth = 0; element && depth < 4; depth += 1, element = element.parentElement) {
    if (element.closest(NON_CAPTION_SELECTORS) || isCaptionControl(element)) return null;
    if (element.matches(PARTICIPANT_AVATAR_SELECTOR)) continue;

    const tile = nearestSpeakerTile(element);
    const identity = tile ? tileIdentitySet(tile, element) : new Set<string>();
    const speechElement = speechElementFrom(element);
    const fallbackText = normalizeCaption(element.textContent ?? "");
    const containsAvatar = Boolean(element.querySelector(PARTICIPANT_AVATAR_SELECTOR));
    const target = speechElement ?? (
      fallbackText.length >= minimumMutationLength(element) &&
      isSpokenCaption(fallbackText, identity) &&
      !containsAvatar
        ? element
        : null
    );
    if (!target) continue;

    if (target.closest(SPACE_ROOT_SELECTORS.join(", "))) return target;

    const rect = target.getBoundingClientRect();
    const isVisibleCaptionShape =
      rect.width >= 200 &&
      rect.height >= 16 &&
      rect.height <= 300 &&
      rect.bottom > 0 &&
      rect.top < window.innerHeight &&
      rect.top > window.innerHeight * 0.3;
    if (isVisibleCaptionShape) return target;
  }
  return null;
}

function heuristicCaptionNodes(root: ParentNode): Element[] {
  if (!(root instanceof Document)) return [];
  const spaceRoots = SPACE_ROOT_SELECTORS.flatMap((selector) => [
    ...root.querySelectorAll(selector)
  ]);

  return spaceRoots.flatMap((spaceRoot) => {
    const rootRect = spaceRoot.getBoundingClientRect();
    if (rootRect.height < 250) return [];
    return [...spaceRoot.querySelectorAll('div[dir="auto"], div[dir="ltr"], span[dir="auto"]')]
      .filter((node) => {
        const text = normalizeCaption(node.textContent ?? "");
        if (text.length < 2 || text.length > 1000 || isCaptionChrome(text)) return false;
        if (node.closest(NON_CAPTION_SELECTORS)) return false;
        const rect = node.getBoundingClientRect();
        const isInCaptionBand =
          rect.width > rootRect.width * 0.45 &&
          rect.top > rootRect.top + rootRect.height * 0.55 &&
          rect.bottom < rootRect.bottom - 55;
        const hasLongTextChild = [...node.children].some(
          (child) => normalizeCaption(child.textContent ?? "").length >= 20
        );
        return isInCaptionBand && !hasLongTextChild;
      });
  });
}

export interface CaptionCandidate {
  text: string;
  element: Element;
}

function captionTile(avatar: Element): Element {
  let tile: Element = avatar;
  for (let depth = 0; depth < 5 && tile.parentElement; depth += 1) {
    const parent = tile.parentElement;
    if (parent.querySelectorAll(PARTICIPANT_AVATAR_SELECTOR).length > 1) break;
    if (parent.matches(SPACE_ROOT_SELECTORS.join(", "))) break;
    tile = parent;
  }
  return tile;
}

function captionsNearSpeakers(root: ParentNode): CaptionCandidate[] {
  const seen = new Set<Element>();
  return [...root.querySelectorAll(PARTICIPANT_AVATAR_SELECTOR)]
    .filter((avatar) => avatar.closest(SPACE_ROOT_SELECTORS.join(", ")) &&
      !avatar.closest(`${PROFILE_SELECTORS}, #x-spaces-translator-root`))
    .flatMap((avatar) => {
      const tile = captionTile(avatar);
      const spoken = [...tile.querySelectorAll(
        'div[dir="auto"], div[dir="ltr"], span[dir="auto"], span[dir="ltr"], p, span'
      )]
        .filter((element) => !seen.has(element) &&
          !element.contains(avatar) &&
          !element.querySelector(PARTICIPANT_AVATAR_SELECTOR) &&
          !isCaptionControl(element))
        .map((element) => {
          seen.add(element);
          return {
            text: normalizeCaption(element.textContent ?? ""),
            element,
            identity: tileIdentitySet(tile, element)
          };
        })
        .filter(({ text, identity }) => isSpokenCaption(text, identity));
      const directed = spoken.filter(({ element }) =>
        element.hasAttribute("dir") || Boolean(element.closest("[dir]"))
      );
      const captions = directed.length
        ? directed
        : spoken.filter(({ text }) => looksLikeSpeech(text));
      return captions.map(({ text, element }) => ({ text, element }));
    });
}

function spaceLiveCaptionNodes(root: ParentNode): Element[] {
  return SPACE_ROOT_SELECTORS
    .flatMap((selector) => [...root.querySelectorAll(selector)])
    .flatMap((spaceRoot) =>
      SPACE_LIVE_SELECTORS.flatMap((selector) => [...spaceRoot.querySelectorAll(selector)])
    );
}

function usableCaptionNodes(nodes: Element[]): CaptionCandidate[] {
  const seen = new Set<string>();
  return nodes
    .filter((node) => !node.closest(`button, [role=button], ${PROFILE_SELECTORS}`) &&
      !isCaptionControl(node))
    .map((element) => {
      const speech = speechElementFrom(element);
      return {
        text: normalizeCaption((speech ?? element).textContent ?? ""),
        element: speech ?? element
      };
    })
    .filter(({ text }) => {
      if (text.length < 2 || seen.has(text)) return false;
      if (text.length > 2000 && splitLiveCaptionBlocks(text).length <= 1) return false;
      if (ROLE_OR_HANDLE.test(text) || isCaptionChrome(text)) return false;
      seen.add(text);
      return true;
    });
}

export function extractCaptions(root: ParentNode): CaptionCandidate[] {
  const primary = expandCaptionCandidates(usableCaptionNodes(
    PRIMARY_SELECTORS.flatMap((selector) => [...root.querySelectorAll(selector)])
  ));
  if (primary.length) return primary;
  const fallback = expandCaptionCandidates(usableCaptionNodes(
    FALLBACK_SELECTORS.flatMap((selector) => [...root.querySelectorAll(selector)])
  ));
  if (fallback.length) return fallback;
  const live = expandCaptionCandidates(usableCaptionNodes(spaceLiveCaptionNodes(root)));
  if (live.length) return live;
  const nearSpeakers = expandCaptionCandidates(captionsNearSpeakers(root));
  if (nearSpeakers.length) return nearSpeakers;
  return expandCaptionCandidates(usableCaptionNodes(heuristicCaptionNodes(root)));
}

export function extractCaptionTexts(root: ParentNode): string[] {
  return extractCaptions(root).map(({ text }) => text);
}

export class CaptionObserver {
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastFullScanAt: number | null = null;
  private readonly recentlySeen = new Map<string, number>();
  private readonly mutationCandidates = new Set<Element>();

  constructor(
    private readonly onCaption: (text: string, element: Element) => void,
    private readonly root: ParentNode = document
  ) {}

  start(): void {
    if (this.observer) return;
    this.lastFullScanAt = null;
    this.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        const targetCandidate = mutationCaptionCandidate(mutation.target);
        if (targetCandidate) this.mutationCandidates.add(targetCandidate);
        for (const addedNode of mutation.addedNodes) {
          const addedCandidate = mutationCaptionCandidate(addedNode);
          if (addedCandidate) this.mutationCandidates.add(addedCandidate);
        }
      }
      this.scheduleScan();
    });
    this.observer.observe(this.root, {
      childList: true,
      subtree: true,
      characterData: true
    });
    this.scheduleScan(0);
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleScan(delay = 500): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.scan(), delay);
  }

  private scan(): void {
    this.timer = null;
    const now = Date.now();
    for (const [text, timestamp] of this.recentlySeen) {
      if (now - timestamp > 30_000) this.recentlySeen.delete(text);
    }

    const mutationCaptions = [...this.mutationCandidates]
      .filter((element) => element.isConnected && !isCaptionControl(element))
      .map((element) => {
        const speech = speechElementFrom(element);
        return {
          text: normalizeCaption((speech ?? element).textContent ?? ""),
          element: speech ?? element
        };
      })
      .filter(({ text, element }) =>
        text.length >= minimumMutationLength(element) &&
        (text.length <= 2000 || splitLiveCaptionBlocks(text).length > 1) &&
        !isCaptionChrome(text)
      );
    this.mutationCandidates.clear();

    const shouldRunFullScan =
      this.lastFullScanAt === null || now - this.lastFullScanAt >= 2_000;
    const fullScanCaptions = shouldRunFullScan ? extractCaptions(this.root) : [];
    if (shouldRunFullScan) this.lastFullScanAt = now;

    for (const { text, element } of [...fullScanCaptions, ...mutationCaptions]) {
      const speeches = captionSpeeches(text);
      const lines = speeches.length ? speeches : (isCaptionChrome(text) || isSystemCaption(text) ? [] : [text]);
      for (const speech of lines) {
        if (this.recentlySeen.has(speech)) continue;
        this.recentlySeen.set(speech, now);
        this.onCaption(speech, element);
      }
    }
  }
}
