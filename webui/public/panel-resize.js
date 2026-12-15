const storageKey = 'codex-webui-panel-widths';
const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(value)));

export function panelLayout(width, {left, right}, {overlay, split, mobile, open}) {
  const leftMax = Math.min(520, width - 440 - (open && !overlay ? 280 : 0));
  const sidebar = mobile ? 0 : clamp(left ?? 275, 200, leftMax);
  const rightMax = overlay ? width - 64 : width - sidebar - 440;
  const defaultWidth = overlay ? 560 : split ? Math.min(width * 0.4, 560) : 340;
  return {
    left: {width: sidebar, min: 200, max: leftMax},
    right: {width: clamp(right ?? defaultWidth, 280, rightMax), min: 280, max: rightMax},
  };
}

export function bottomLayout(viewport, saved) {
  const min = 104;
  const max = Math.max(min, Math.floor(viewport) - 260);
  return {height: clamp(saved ?? Math.min(0.34 * viewport, 300), min, max), min, max};
}

export function installPanelResize() {
  const body = document.body;
  const sizes = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const side of ['left', 'right', 'bottom']) {
      if (Number.isFinite(saved?.[side])) sizes[side] = saved[side];
    }
  } catch { /* Use the defaults when storage is unavailable. */ }
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(sizes)); } catch { /* Session only. */ }
  }

  const handles = [];
  let layout, drag;
  function update() {
    const width = window.innerWidth;
    const mobile = document.documentElement.classList.contains('mobile-device');
    const overlay = width <= 1200;
    const open = body.matches('.side-panel-open,.summary-panel-open');
    const split = body.classList.contains('review-split-open');
    layout = panelLayout(width, sizes, {mobile, overlay, open, split});
    layout.bottom = bottomLayout(window.visualViewport?.height ?? window.innerHeight, sizes.bottom);
    body.style.setProperty('--bottom-panel-size', layout.bottom.height + 'px');
    if (width <= 720) {
      for (const prop of ['--sidebar-w', '--right-panel-w', '--overlay-width']) body.style.removeProperty(prop);
    } else {
      body.style.setProperty('--sidebar-w', layout.left.width + 'px');
      body.style.setProperty('--right-panel-w', (open && !overlay ? layout.right.width : 0) + 'px');
      body.style.setProperty('--overlay-width', layout.right.width + 'px');
    }
    for (const {handle, side} of handles) {
      const range = layout[side];
      handle.setAttribute('aria-valuenow', range.height ?? range.width);
      handle.setAttribute('aria-valuemin', range.min);
      handle.setAttribute('aria-valuemax', range.max);
    }
  }
  function resize(side, value) {
    const {min, max} = layout[side];
    sizes[side] = clamp(value, min, max);
    update();
  }
  function finish(cancel = false) {
    if (!drag) return;
    const {side, previous, handle, id} = drag;
    drag = null;
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    if (cancel) sizes[side] = previous;
    else save();
    body.classList.remove('resizing-panel', 'resizing-bottom');
    update();
  }
  function addHandle(panelId, side, label) {
    const panel = document.getElementById(panelId);
    const bottom = side === 'bottom';
    const axis = bottom ? 'clientY' : 'clientX';
    const dimension = bottom ? 'height' : 'width';
    const handle = document.createElement('div');
    handle.className = 'panel-resizer';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', bottom ? 'horizontal' : 'vertical');
    handle.setAttribute('aria-controls', panelId);
    handle.setAttribute('aria-label', label);
    handle.title = bottom ? '拖动调整高度，双击恢复默认' : '拖动调整宽度，双击恢复默认';
    const direction = side === 'left' ? 1 : -1;
    handle.onpointerdown = e => {
      if (drag || !e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      drag = {handle, side, id: e.pointerId, start: e[axis],
        size: panel.getBoundingClientRect()[dimension], previous: sizes[side]};
      body.classList.add('resizing-panel');
      body.classList.toggle('resizing-bottom', bottom);
    };
    handle.onpointermove = e => {
      if (drag?.id === e.pointerId) resize(side, drag.size + direction * (e[axis] - drag.start));
    };
    handle.onpointerup = handle.onlostpointercapture = e => {
      if (drag?.id === e.pointerId) finish();
    };
    handle.onpointercancel = e => { if (drag?.id === e.pointerId) finish(true); };
    handle.ondblclick = () => { delete sizes[side]; update(); save(); };
    handle.onkeydown = e => {
      const {[dimension]: size, min, max} = layout[side];
      const step = (e.shiftKey ? 40 : 10) * direction;
      const keys = bottom
        ? {ArrowUp: size - step, ArrowDown: size + step, Home: min, End: max}
        : {ArrowLeft: size - step, ArrowRight: size + step, Home: min, End: max};
      if (!Object.hasOwn(keys, e.key)) return;
      e.preventDefault();
      resize(side, keys[e.key]);
      save();
    };
    panel.append(handle);
    handles.push({handle, side});
  }
  addHandle('sidebar', 'left', '项目栏宽度');
  addHandle('sidePanel', 'right', '工具栏宽度');
  addHandle('summaryPanel', 'right', '摘要栏宽度');
  addHandle('bottomPanel', 'bottom', '底栏高度');
  window.visualViewport?.addEventListener('resize', update);
  window.addEventListener('blur', () => finish());
  window.addEventListener('resize', () => { finish(); update(); });
  window.addEventListener('keydown', e => {
    if (drag && e.key === 'Escape') {
      e.stopPropagation();
      finish(true);
    }
  }, true);
  // A media query can toggle mobile-device after the resize event.
  const observer = new MutationObserver(update);
  for (const element of [body, document.documentElement]) {
    observer.observe(element, {attributes: true, attributeFilter: ['class']});
  }
  update();
}
