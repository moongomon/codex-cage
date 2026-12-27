import { describe, expect, test } from "bun:test";
import { codexInterfaceMark } from "../public/codex-brand.js";
import { codexIcon, codexIconNodes, hydrateCodexIcons } from "../public/codex-icons.js";

describe("Codex icon assets", () => {
  test("uses the exact Lucide 0.456 paths extracted from Codex.app", () => {
    expect(codexIconNodes.paperclip).toContain("m21.44 11.05-9.19 9.19");
    expect(codexIconNodes.panelLeft).toContain('width="18" height="18" x="3" y="3" rx="2"');
    expect(codexIconNodes.panelBottom).toContain("M3 15h18");
    expect(codexIconNodes.refreshCw).toContain("M3 12a9 9 0 0 1 9-9");
    expect(codexIconNodes.folderOpen).toContain("m6 14 1.5-2.9");
  });

  test("renders the terminal mark without the application icon or wordmark glyphs", () => {
    const html = codexInterfaceMark("assistant-mark");
    expect(html).toContain('data-codex-interface-mark');
    expect(html).toContain('viewBox="0 0 28 28"');
    expect(html).toContain("M5 6 14 14");
    expect(html).not.toContain("M71.5488 20.428");
    expect(html).not.toContain("img");
  });

  test("renders a standard icon slot", () => {
    const html = codexIcon("arrowUp", "send-icon");
    expect(html).toContain('class="icon-slot send-icon"');
    expect(html).toContain('viewBox="0 0 24 24"');
    expect(html).toContain("M12 19V5");
  });

  test("renders distinct filled pause and continue icons", () => {
    expect(codexIcon("pause").match(/<rect /g)).toHaveLength(2);
    expect(codexIcon("play")).toContain('<path');
    for (const name of ["pause", "play"]) expect(codexIcon(name)).toContain('fill="currentColor"');
  });

  test("renders the filled stop square", () => {
    const html = codexIcon("square", "stop-icon");
    expect(html).toContain('class="icon-slot stop-icon"');
    expect(html).toContain('fill="currentColor"');
    expect(html).toContain('stroke="none"');
  });

  test("hydrates static placeholders", () => {
    const nodes = [{ dataset: { icon: "plus" }, innerHTML: "" }];
    hydrateCodexIcons({ querySelectorAll: () => nodes });
    expect(nodes[0].innerHTML).toContain("M5 12h14");
  });
});
