// The shared i18n helper (js/i18n.js) is a classic script loaded before the game bundle.
interface I18nApi {
  readonly lang: string;
  t(key: string, vars?: Record<string, string | number>): string;
  has(key: string): boolean;
  applyStatic(root?: ParentNode): void;
  voice(key: string): string;
  /** The clip for a line, with how long it lasts and when each caption word starts (s), or null. */
  voiceClip(key: string): { key: string; url: string; seconds: number; words: number[] | null } | null;
  say(key: string): HTMLAudioElement | null;
  readonly voiced: boolean;
}
declare const I18n: I18nApi;
declare function T(key: string, vars?: Record<string, string | number>): string;
interface Window {
  I18n?: I18nApi;
  T?: (key: string, vars?: Record<string, string | number>) => string;
  __LLR?: unknown;
}
