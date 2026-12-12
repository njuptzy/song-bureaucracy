import { readonly, shallowRef, watch } from "vue";
import zh from "./dictionaries/zh-CN.json" with { type: "json" };
import en from "./dictionaries/en.json" with { type: "json" };
import { readText, writeText } from "../state/browser_storage.js";

const storageKey = "song-bureaucracy.locale";
const defaultLocale = "zh-CN";
const dictionaries = new Map([[defaultLocale, zh], ["en", en]]);
// Register additional JSON dictionaries here as dynamic import functions.
const loaders = new Map();
const savedLocale = readText(storageKey);
const active = shallowRef(dictionaries.has(savedLocale) ? savedLocale : defaultLocale);
const pending = new Map();
const labelKeys = new Map(Object.entries(zh)
  .filter(([key]) => /(?:^|\.)(?:terms|labels)\./.test(key))
  .map(([key, value]) => [value, key]));
let request = 0;

export const locale = readonly(active);

export function t(key, values = {}) {
  const dictionary = dictionaries.get(active.value);
  const message = Object.hasOwn(dictionary, key) ? dictionary[key] : (Object.hasOwn(zh, key) ? zh[key] : key);
  return message.replace(/\{(\w+)\}/g, (match, name) =>
    Object.hasOwn(values, name) ? String(values[name] ?? "") : match);
}

/** Translate an exact, known UI term at the rendering boundary. */
export function label(value) {
  const key = labelKeys.get(value);
  return key ? t(key) : value;
}

export function onLocaleChange(callback) {
  return watch(active, callback, { flush: "sync" });
}

if (globalThis.document) {
  watch(active, (language) => { document.documentElement.lang = language; },
    { immediate: true, flush: "sync" });
}

async function selectLocale(next, persist) {
  const currentRequest = ++request;
  if (!dictionaries.has(next)) {
    const load = loaders.get(next);
    if (!load) return false;
    if (!pending.has(next)) pending.set(next, Promise.resolve().then(load));
    try {
      const module = await pending.get(next);
      dictionaries.set(next, module.default);
    } catch {
      return false;
    } finally {
      pending.delete(next);
    }
  }
  if (currentRequest !== request) return false;
  active.value = next;
  if (persist) writeText(storageKey, next);
  return true;
}

export function setLocale(next) {
  return selectLocale(next, true);
}

globalThis.window?.addEventListener?.("storage", (event) => {
  if (event.key === storageKey) void selectLocale(event.newValue || defaultLocale, false);
});

// If a previously saved optional language becomes available, restore it lazily.
if (loaders.has(savedLocale)) void selectLocale(savedLocale, false);
