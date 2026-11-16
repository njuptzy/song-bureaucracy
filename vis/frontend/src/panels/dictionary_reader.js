import { resolveEntityDictionary, mentionNames } from '../domain/dictionary_entry.js';
import { collectiveDictionaryTitles } from '../domain/collective_dictionary.js';

/** Read-only dictionary cache shared by all detail consumers in one canvas. */
export function createDictionaryReader({ getData, onEntryLoaded, fetchEntry = fetch }) {
  const collectiveEntryCache = new Map();
  const referencedDictionaryEntries = new Map();
  let disposed = false;
function collectiveDictionaryEntry(title) {
  const direct = getData().dictionary?.[title];
  if (direct) return { ...direct, title };
  if (collectiveEntryCache.has(title)) return collectiveEntryCache.get(title);
  collectiveEntryCache.set(title, null);
  fetchEntry(`/api/dictionary/entry?title=${encodeURIComponent(title)}`, { cache: "no-store" })
    .then(response => response.ok ? response.json() : null)
    .then(entry => {
      if (!entry || entry.error) return;
      collectiveEntryCache.set(title, entry);
      if (!disposed) onEntryLoaded();
    }).catch(() => collectiveEntryCache.delete(title));
  return null;
}

function entityDictionary(entity) {
  const resolved = resolveEntityDictionary(getData(), entity || {});
  const collectiveEntries = collectiveDictionaryTitles(getData(), entity?.id)
    .map(collectiveDictionaryEntry).filter(Boolean);
  return { ...resolved, collectiveEntries };
}

function entityNameHighlightTerms(entity) {
  if (!entity?.title) return [];
  const resolvedDictionary = entityDictionary(entity);
  const sources = resolvedDictionary.via ? resolvedDictionary.sourceEntries : [];
  return [...new Set([
    entity.title,
    ...sources.flatMap((entry) => mentionNames(entity.title, entry.title)),
  ])];
}

function referencedDictionaryEntry(title) {
  const cached = referencedDictionaryEntries.get(title);
  if (cached) return cached;
  const state = { status: "loading", entry: null };
  referencedDictionaryEntries.set(title, state);
  fetchEntry(`/api/dictionary/entry?title=${encodeURIComponent(title)}`, { cache: "no-store" })
    .then((response) => (response.ok ? response.json() : null))
    .then((entry) => {
      state.status = entry && !entry.error ? "loaded" : "missing";
      state.entry = entry && !entry.error ? entry : null;
    })
    .catch(() => { state.status = "missing"; })
    .finally(() => {
      if (!disposed) onEntryLoaded();
    });
  return state;
}
  return { entityDictionary, entityNameHighlightTerms, referencedDictionaryEntry,
    dispose() { disposed = true; } };
}
