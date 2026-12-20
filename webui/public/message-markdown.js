import { marked } from 'marked';
import DOMPurify from 'dompurify';

export const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

export function agentMessageText(item = {}, fallback = "") {
  let text;
  if (typeof item.text === "string") text = item.text;
  else if (typeof item.content === "string") text = item.content;
  else if (!Array.isArray(item.content)) text = fallback;
  else text = item.content.map((part) => {
    if (typeof part === "string") return part;
    if (!part || typeof part !== "object") return "";
    return typeof part.text === "string" ? part.text
      : typeof part.content === "string" ? part.content
        : typeof part.value === "string" ? part.value : "";
  }).join("") || fallback;
  return stripAgentInternalMarkup(text);
}

export function stripAgentInternalMarkup(value = "") {
  const source = String(value || "");
  const cleaned = source.replace(/\n*<oai-mem-citation>\s*[\s\S]*?<\/oai-mem-citation>\s*/gi, "");
  return cleaned === source ? source : cleaned.trimEnd();
}

// CommonMark only recognizes **...** when the delimiter runs are "flanking". CJK
// ideographs are letters, not whitespace or punctuation, so 原**“重点”**后文 and
// **粗体。**中文 are rejected. Pad the outside of a span that borders CJK with an
// invisible whitespace sentinel so the run becomes flanking, then strip it again.
// The thin space must sit next to the delimiter, because a zero-width space is not
// whitespace and would hide the delimiter from the flanking check. Only the full
// pairs are stripped, so a genuine thin space in the content survives.
const CJK_CHAR = /[\u2E80-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;
const CJK_PAD_BEFORE = "\u200B\u2009";
const CJK_PAD_AFTER = "\u2009\u200B";
const CJK_SENTINELS = /\u200B\u2009|\u2009\u200B/g;
export const stripCjkSentinels = (html = "") => html.replace(CJK_SENTINELS, "");

export function padCjkEmphasis(source = "") {
  return source.replace(/(?<!\*)\*\*(?!\*)[^\n]+?(?<!\*)\*\*/g, (span, offset, whole) => {
    const prev = offset > 0 ? whole[offset - 1] : "";
    const next = offset + span.length < whole.length ? whole[offset + span.length] : "";
    const padBefore = Boolean(prev) && !/\s/.test(prev) && CJK_CHAR.test(prev);
    const padAfter = Boolean(next) && !/\s/.test(next) && CJK_CHAR.test(next);
    if (!padBefore && !padAfter) return span;
    return `${padBefore ? CJK_PAD_BEFORE : ""}${span}${padAfter ? CJK_PAD_AFTER : ""}`;
  });
}


// Preview text can outlive its original file owner. Parse only display
// markup and never create URLs, action controls or resource requests.
const renderer = new marked.Renderer();
renderer.html = ({text}) => escapeHtml(text);
renderer.image = ({text}) => escapeHtml(text);
renderer.link = function({tokens}) { return this.parser.parseInline(tokens); };
renderer.checkbox = ({checked}) => checked ? '☑ ' : '☐ ';

export function previewMarkdown(text) {
  const source=padCjkEmphasis(stripAgentInternalMarkup(text));
  const html=marked.parse(source,{async:false,renderer,gfm:true,breaks:true});
  const fragment=DOMPurify.sanitize(stripCjkSentinels(html),{
    RETURN_DOM_FRAGMENT:true,
    ALLOWED_TAGS:['blockquote','br','code','del','em','h1','h2','h3','h4','h5','h6',
      'hr','li','ol','p','pre','strong','table','tbody','td','th','thead','tr','ul'],
    ALLOWED_ATTR:['start'],ALLOW_ARIA_ATTR:false,ALLOW_DATA_ATTR:false
  });
  // Preserve table semantics. A wide table scrolls independently of chat.
  for(const table of fragment.querySelectorAll('table')){
    const viewport=document.createElement('div');
    viewport.className='preview-table';
    table.replaceWith(viewport);
    viewport.append(table);
  }
  return fragment;
}
