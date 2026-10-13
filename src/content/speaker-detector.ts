import { PROFILE_SELECTORS } from "./caption-observer";

export interface SpeakerInfo {
  name: string;
  handle: string;
}

const AVATAR_SELECTOR = '[data-testid^="UserAvatar-Container-"]';
const SPEAKING_LABEL = /speaking|is talking|正在讲话|正在说话|正在发言/i;
const ROLE_LABELS = new Set([
  "host", "co-host", "cohost", "speaker", "listener", "you",
  "主持人", "联合主持人", "发言人", "演讲者", "听众", "你"
]);

function handleFromAvatar(avatar: Element): string {
  return (avatar.getAttribute("data-testid") ?? "").replace("UserAvatar-Container-", "").trim();
}

function participantTile(avatar: Element): Element {
  let tile: Element = avatar;
  for (let depth = 0; depth < 5 && tile.parentElement; depth += 1) {
    const parent = tile.parentElement;
    if (parent.querySelectorAll(AVATAR_SELECTOR).length > 1) break;
    tile = parent;
  }
  return tile;
}

export function speakerFromTile(
  tile: Element,
  handle: string,
  caption: Element | null = null
): SpeakerInfo | null {
  if (!handle) return null;
  const lines = [...tile.querySelectorAll("*")]
    .filter((element) =>
      element.children.length === 0 &&
      (!caption || (element !== caption && !caption.contains(element)))
    )
    .map((element) => (element.textContent ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const name = lines.find((line) =>
    !line.startsWith("@") &&
    !ROLE_LABELS.has(line.toLowerCase()) &&
    line.length <= 50 &&
    line.split(" ").length <= 4
  );
  return { name: name ?? handle, handle };
}

function hasRunningAnimation(element: Element): boolean {
  const animationName = getComputedStyle(element).animationName;
  return Boolean(animationName) && animationName !== "none";
}

function isSpeaking(tile: Element): boolean {
  const labelled = [tile, ...tile.querySelectorAll("[aria-label]")];
  if (labelled.some((element) => SPEAKING_LABEL.test(element.getAttribute("aria-label") ?? ""))) {
    return true;
  }
  return [tile, ...tile.querySelectorAll("*")].slice(0, 40).some(hasRunningAnimation);
}

function participantAvatars(root: ParentNode): Element[] {
  return [...root.querySelectorAll(AVATAR_SELECTOR)]
    .filter((avatar) => !avatar.closest(`article, ${PROFILE_SELECTORS}, #x-spaces-translator-root`));
}

export function speakerNearCaption(caption: Element | null): SpeakerInfo | null {
  for (let element = caption?.parentElement ?? null, depth = 0;
    element && depth < 3;
    element = element.parentElement, depth += 1) {
    const avatars = participantAvatars(element);
    if (avatars.length === 1) {
      return speakerFromTile(participantTile(avatars[0]), handleFromAvatar(avatars[0]), caption);
    }
  }
  return null;
}

export function detectActiveSpeaker(root: ParentNode = document): SpeakerInfo | null {
  for (const avatar of participantAvatars(root)) {
    const tile = participantTile(avatar);
    if (isSpeaking(tile)) return speakerFromTile(tile, handleFromAvatar(avatar));
  }
  return null;
}

export function detectLikelySpeaker(root: ParentNode = document): SpeakerInfo | null {
  const speaking = detectActiveSpeaker(root);
  if (speaking) return speaking;
  const avatars = participantAvatars(root);
  if (avatars.length !== 1) return null;
  return speakerFromTile(participantTile(avatars[0]), handleFromAvatar(avatars[0]));
}

export function resolveCaptionSpeaker(
  caption: Element | null,
  recent: SpeakerInfo | null,
  detect: () => SpeakerInfo | null = () => detectActiveSpeaker()
): SpeakerInfo | null {
  return speakerNearCaption(caption) ?? recent ?? detect();
}

export function formatSpeaker(speaker: SpeakerInfo): string {
  return speaker.name && speaker.name !== speaker.handle
    ? `${speaker.name} @${speaker.handle}`
    : `@${speaker.handle}`;
}

export function stripSpeakerLabel(text: string, speaker: SpeakerInfo): string {
  let speech = text.replace(/\s+/g, " ").trim();
  const labels = [speaker.name, `@${speaker.handle}`]
    .filter((label, index, values) => label && values.indexOf(label) === index);
  for (let pass = 0; pass < labels.length; pass += 1) {
    for (const label of labels) {
      if (!speech.startsWith(label)) continue;
      const boundary = speech.slice(label.length, label.length + 1);
      if (boundary && !/[\s:：\-–—|]/.test(boundary)) continue;
      speech = speech.slice(label.length).replace(/^[\s:：\-–—|]+/, "");
      break;
    }
  }
  return speech;
}

interface SpeakerSample {
  at: number;
  speaker: SpeakerInfo;
}

export class SpeakerTimeline {
  private readonly samples: SpeakerSample[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly detect: () => SpeakerInfo | null = () => detectLikelySpeaker(),
    private readonly now: () => number = () => Date.now()
  ) {}

  start(intervalMs = 500): void {
    if (this.timer) return;
    this.sample();
    this.timer = setInterval(() => this.sample(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  sample(): void {
    const speaker = this.detect();
    const at = this.now();
    if (speaker) this.samples.push({ at, speaker });
    while (this.samples.length && at - this.samples[0].at > 120_000) this.samples.shift();
  }

  speakerBetween(start: number, end: number): SpeakerInfo | null {
    const counts = new Map<string, { speaker: SpeakerInfo; count: number }>();
    for (const sample of this.samples) {
      if (sample.at < start || sample.at > end) continue;
      const entry = counts.get(sample.speaker.handle) ?? { speaker: sample.speaker, count: 0 };
      entry.count += 1;
      counts.set(sample.speaker.handle, entry);
    }
    let best: { speaker: SpeakerInfo; count: number } | null = null;
    for (const entry of counts.values()) {
      if (!best || entry.count > best.count) best = entry;
    }
    return best?.speaker ?? null;
  }

  recentSpeaker(withinMs = 3000): SpeakerInfo | null {
    const end = this.now();
    return this.speakerBetween(end - withinMs, end);
  }

  lastSpeaker(): SpeakerInfo | null {
    return this.samples.at(-1)?.speaker ?? null;
  }
}

export function resolveAudioSpeaker(
  timeline: SpeakerTimeline,
  startedAt?: number,
  endedAt?: number,
  detect: () => SpeakerInfo | null = () => detectLikelySpeaker()
): SpeakerInfo | null {
  if (typeof startedAt === "number" && typeof endedAt === "number") {
    const during = timeline.speakerBetween(startedAt, endedAt);
    if (during) return during;
  }
  return timeline.recentSpeaker() ?? timeline.lastSpeaker() ?? detect();
}
