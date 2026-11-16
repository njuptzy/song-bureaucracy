/** Shared change/name tooltip. Content is supplied by the history model. */
export function createHoverCard({ getCardElement, onChange, afterRender = () => Promise.resolve(),
  browser = globalThis.window, hideDelay = 140 } = {}) {
  let timer = null, anchor = null, revision = 0, disposed = false, listening = false;
  function keep() { if (timer != null) browser.clearTimeout(timer); timer = null; }
  function hide() {
    revision++; keep(); anchor?.removeAttribute('aria-describedby'); anchor = null; onChange(null);
  }
  function scheduleHide() { keep(); if (!disposed) timer = browser.setTimeout(hide, hideDelay); }
  function dismiss(event) {
    if (event.type === 'keydown' && event.key !== 'Escape') return;
    if (event.type === 'scroll' && getCardElement()?.contains(event.target)) return;
    hide();
  }
  async function show(nextAnchor, payload) {
    hide();
    if (disposed || !payload) return;
    const generation = revision;
    anchor = nextAnchor; anchor.setAttribute('aria-describedby', 'hierarchy-change-hover');
    const hover = { when:'', lines:[], ...payload, style:{left:'0px',top:'0px',visibility:'hidden'} };
    onChange(hover);
    await afterRender();
    if (disposed || generation !== revision || anchor !== nextAnchor || !anchor.isConnected) return;
    const card = getCardElement()?.getBoundingClientRect();
    if (!card) return;
    const box = anchor.getBoundingClientRect();
    const left = box.right + 12 + card.width <= browser.innerWidth - 12
      ? box.right + 12 : box.left - card.width - 12;
    onChange({ ...hover, style: {
      left:`${Math.max(12,Math.min(left,browser.innerWidth-card.width-12))}px`,
      top:`${Math.max(12,Math.min(box.top,browser.innerHeight-card.height-12))}px`,
    } });
  }
  function listen() {
    if (listening || disposed) return;
    listening = true;
    browser.addEventListener('resize',dismiss);
    browser.addEventListener('scroll',dismiss,true);
    browser.addEventListener('keydown',dismiss);
  }
  function dispose() {
    disposed = true; hide();
    if (!listening) return;
    browser.removeEventListener('resize',dismiss);
    browser.removeEventListener('scroll',dismiss,true);
    browser.removeEventListener('keydown',dismiss);
    listening = false;
  }
  return { keep, hide, scheduleHide, dismiss, show, listen, dispose };
}
