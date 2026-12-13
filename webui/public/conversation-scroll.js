// Content growth changes the gap to the bottom even when the reader hasn't moved.
// Track movement separately so a pending animation frame can't undo a scroll up.
export function conversationScroll(root, button) {
  const view = root.ownerDocument.defaultView;
  let following = true;
  let lastTop = root.scrollTop;
  let frame = null;
  const atBottom = () => root.scrollHeight - root.clientHeight - root.scrollTop <= 2;

  function track() {
    if (atBottom()) following = true;
    else if (root.scrollTop < lastTop) following = false;
    lastTop = root.scrollTop;
    button.hidden = following;
  }

  function update() {
    if (frame !== null) return;
    frame = view.requestAnimationFrame(() => {
      frame = null;
      track();
      if (following && !atBottom()) {
        root.scrollTop = root.scrollHeight;
        lastTop = root.scrollTop;
      }
    });
  }

  function restore(top) {
    root.scrollTop = top;
    lastTop = root.scrollTop;
    following = atBottom();
    button.hidden = following;
  }

  function latest() {
    following = true;
    button.hidden = true;
    root.scrollTop = root.scrollHeight;
    lastTop = root.scrollTop;
    update();
  }

  root.addEventListener('scroll', track, { passive: true });
  root.addEventListener('load', update, true);
  new view.ResizeObserver(update).observe(root);
  button.addEventListener('click', latest);
  return { update, latest, restore, get following() { return following; } };
}
