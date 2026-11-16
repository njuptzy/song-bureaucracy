/**
 * Canvas metrics adapter for legacy timeline annotation packing. The layout
 * accepts this function rather than reaching into DOM itself. All engines use
 * the explicitly registered font; the view invalidates geometry after loading.
 */
export function createCanvasTextMetrics(family, getDocument = () => globalThis.document) {
  let context;
  return (text, fontSize = 10) => {
    const content=String(text ?? '');
    context ||= getDocument()?.createElement('canvas')?.getContext('2d');
    if (!context) return content.length * fontSize;
    context.font=`${fontSize}px ${family}`;
    return context.measureText(content).width;
  };
}
