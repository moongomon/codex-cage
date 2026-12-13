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

export function installPanelResize() {
  const body = document.body;
  const widths = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    for (const side of ['left', 'right']) {
      if (Number.isFinite(saved?.[side])) widths[side] = saved[side];
    }
  } catch { /* Use the defaults when storage is unavailable. */ }
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(widths)); } catch { /* Session only. */ }
  }

  const handles = [];
  let layout, drag;
  function update() {
    const width = window.innerWidth;
    const mobile = document.documentElement.classList.contains('mobile-device');
    const overlay = width <= 1200;
    const open = body.matches('.side-panel-open,.summary-panel-open');
    const split = body.classList.contains('review-split-open');
    layout = panelLayout(width, widths, {mobile, overlay, open, split});
    if (width <= 720) {
      for (const prop of ['--sidebar-w', '--right-panel-w', '--overlay-width']) body.style.removeProperty(prop);
      return;
    }
    body.style.setProperty('--sidebar-w', layout.left.width + 'px');
    body.style.setProperty('--right-panel-w', (open && !overlay ? layout.right.width : 0) + 'px');
    body.style.setProperty('--overlay-width', layout.right.width + 'px');
    for (const {handle, side} of handles) {
      const range = layout[side];
      handle.setAttribute('aria-valuenow', range.width);
      handle.setAttribute('aria-valuemin', range.min);
      handle.setAttribute('aria-valuemax', range.max);
    }
  }
  function resize(side, value) {
    const {min, max} = layout[side];
    widths[side] = clamp(value, min, max);
    update();
  }
  function finish(cancel = false) {
    if (!drag) return;
    const {side, previous, handle, id} = drag;
    drag = null;
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    if (cancel) widths[side] = previous;
    else save();
    body.classList.remove('resizing-panel');
    update();
  }
  function addHandle(panelId, side, label) {
    const panel = document.getElementById(panelId);
    const handle = document.createElement('div');
    handle.className = 'panel-resizer';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-controls', panelId);
    handle.setAttribute('aria-label', label);
    handle.title = '拖动调整宽度，双击恢复默认';
    const direction = side === 'left' ? 1 : -1;
    handle.onpointerdown = e => {
      if (drag || !e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      drag = {handle, side, id: e.pointerId, start: e.clientX,
        width: panel.getBoundingClientRect().width, previous: widths[side]};
      body.classList.add('resizing-panel');
    };
    handle.onpointermove = e => {
      if (drag?.id === e.pointerId) resize(side, drag.width + direction * (e.clientX - drag.start));
    };
    handle.onpointerup = handle.onlostpointercapture = e => {
      if (drag?.id === e.pointerId) finish();
    };
    handle.onpointercancel = e => { if (drag?.id === e.pointerId) finish(true); };
    handle.ondblclick = () => { delete widths[side]; update(); save(); };
    handle.onkeydown = e => {
      const {width, min, max} = layout[side];
      const step = (e.shiftKey ? 40 : 10) * direction;
      const keys = {ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max};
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
  window.addEventListener('blur', () => finish());
  window.addEventListener('resize', () => { finish(); update(); });
  window.addEventListener('keydown', e => {
    if (drag && e.key === 'Escape') {
      e.stopPropagation();
      finish(true);
    }
  }, true);
  new MutationObserver(update).observe(body, {attributes: true, attributeFilter: ['class']});
  update();
}
