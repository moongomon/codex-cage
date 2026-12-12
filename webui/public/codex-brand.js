const TERMINAL_PATH = 'M5 6 14 14 5 22 3 20 10 14 3 8ZM14 19H25V22H14Z';

export function codexInterfaceMark(className = "") {
  return `<span class="codex-interface-mark${className ? ` ${className}` : ""}" data-codex-interface-mark><svg viewBox="0 0 28 28" aria-hidden="true"><path d="${TERMINAL_PATH}" fill="currentColor" stroke="none"/></svg></span>`;
}
