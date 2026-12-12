import assert from "node:assert/strict";
import test from "node:test";
import "vue";
import zh from "../../src/text/dictionaries/zh-CN.json" with { type: "json" };
import en from "../../src/text/dictionaries/en.json" with { type: "json" };

const placeholders = (message) => [...new Set(
  Array.from(message.matchAll(/\{(\w+)\}/g), ([, name]) => name),
)].sort();

test("the bundled dictionaries have matching keys and interpolation fields", () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const [key, message] of Object.entries(zh)) {
    assert.ok(message.trim() && en[key].trim(), key);
    assert.deepEqual(placeholders(en[key]), placeholders(message), key);
  }
});

test("language preference updates the interface and follows same-origin storage changes", async () => {
  const events = new EventTarget();
  const values = new Map([["song-bureaucracy.locale", "en"]]);
  events.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  globalThis.window = events;
  globalThis.document = { documentElement: {} };
  try {
    const { label, locale, onLocaleChange, setLocale, t } = await import("../../src/text/dict.js");
    assert.equal(locale.value, "en");
    assert.equal(document.documentElement.lang, "en");
    assert.equal(t("app.jumpHierarchy", { title: "左藏库", year: 1082 }), "↳ Locate 左藏库 in the 1082 hierarchy");
    assert.equal(label("史料原文，逐字保留"), "史料原文，逐字保留");
    const observed = [];
    const stop = onLocaleChange((language) => observed.push(language));
    assert.equal(await setLocale("zh-CN"), true);
    assert.equal(values.get("song-bureaucracy.locale"), "zh-CN");
    events.dispatchEvent(Object.assign(new Event("storage"), {
      key: "song-bureaucracy.locale",
      newValue: "en",
    }));
    assert.equal(t("app.title"), en["app.title"]);
    assert.equal(document.documentElement.lang, "en");
    assert.equal(await setLocale("unregistered"), false);
    assert.deepEqual(observed, ["zh-CN", "en"]);
    stop();
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});
