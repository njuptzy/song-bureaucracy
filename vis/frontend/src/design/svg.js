/** Rendering primitive: explicit document injection supports detached SVG and tests. */
export function svgElement(tag, attributes = {}, doc = document) {
  const element = doc.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  return element;
}
