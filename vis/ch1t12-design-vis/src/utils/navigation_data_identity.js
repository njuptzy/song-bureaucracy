// Only explicit evidence-only merges share an identity. Reloads and revision
// previews create new objects and must invalidate structural navigation caches.
const identities = new WeakMap();

export function navigationDataIdentity(data) {
  return identities.get(data) || data;
}

export function inheritNavigationDataIdentity(source, enriched) {
  identities.set(enriched, navigationDataIdentity(source));
  return enriched;
}
