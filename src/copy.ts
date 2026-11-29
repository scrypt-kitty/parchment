/** Turning a selection in the rendered document into clipboard content.
 *
 *  Two formats: styled (HTML plus a clean plain-text fallback) and Markdown
 *  (the source text of the blocks the selection covers). Pure DOM in, strings
 *  out, so it can be tested without a webview. */
import DOMPurify from "dompurify";

import type { CopyFormat } from "./prefs";

export interface CopyPayload {
  text: string;
  /** Present for styled copies only. */
  html?: string;
}

/** Injected interface elements that are never part of the document's content. */
const CHROME = ".copy-code, .heading-anchor";

/** Containers whose whitespace-only text nodes are just source formatting. */
const CONTAINERS = new Set(["TABLE", "THEAD", "TBODY", "TR", "UL", "OL", "DL", "BLOCKQUOTE", "DETAILS"]);

const BLOCKS = new Set([
  "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "TR", "PRE", "BLOCKQUOTE",
  "UL", "OL", "TABLE", "HR", "DIV", "DT", "DD", "DL", "DETAILS", "SUMMARY",
]);

/** Restricts `range` to the part that lies inside `root`, or null when it does
 *  not touch it. Select All can anchor outside the document container. */
export function clampToRoot(range: Range, root: HTMLElement): Range | null {
  if (!range.intersectsNode(root)) return null;
  const clamped = range.cloneRange();
  const bounds = root.ownerDocument.createRange();
  bounds.selectNodeContents(root);
  if (clamped.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) {
    clamped.setStart(bounds.startContainer, bounds.startOffset);
  }
  if (clamped.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) {
    clamped.setEnd(bounds.endContainer, bounds.endOffset);
  }
  return clamped.collapsed ? null : clamped;
}

export function copyPayload(
  format: CopyFormat,
  range: Range,
  root: HTMLElement,
  source: string,
): CopyPayload {
  if (format === "markdown") return { text: selectionToMarkdown(range, root, source) };
  return selectionToStyled(range);
}

/** Rendered text of a node, without interface chrome and with block structure
 *  kept as line breaks. */
export function plainText(node: Node, startInPre = false): string {
  const out: string[] = [];
  const walk = (n: Node, inPre: boolean): void => {
    if (n.nodeType === Node.TEXT_NODE) {
      const value = n.nodeValue ?? "";
      if (!value.trim() && CONTAINERS.has(n.parentElement?.tagName ?? "")) return;
      out.push(inPre ? value : value.replace(/\s+/g, " "));
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE && n.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    const el = n as Element;
    if (el.nodeType === Node.ELEMENT_NODE && el.matches(CHROME)) return;
    const tag = el.nodeType === Node.ELEMENT_NODE ? el.tagName : "";
    if (tag === "BR") {
      out.push("\n");
      return;
    }
    const pre = inPre || tag === "PRE";
    if (BLOCKS.has(tag)) out.push("\n");
    let cells = 0;
    el.childNodes.forEach((child) => {
      // Cells of one row are tab-separated so tables paste into spreadsheets.
      if (tag === "TR" && child.nodeType === Node.ELEMENT_NODE && cells++ > 0) out.push("\t");
      walk(child, pre);
    });
    if (BLOCKS.has(tag)) out.push("\n");
  };
  walk(node, startInPre);
  const text = out
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  // Indentation is content inside preformatted text, so only trim around it.
  return startInPre ? text.replace(/^\n+|\s+$/g, "") : text.trim();
}

/** True when a range lies inside preformatted text. A cloned fragment from
 *  inside <pre> has no <pre> of its own, so this has to be asked of the range. */
function insidePre(range: Range): boolean {
  const node = range.commonAncestorContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return el?.closest("pre") != null;
}

export function selectionToStyled(range: Range): CopyPayload {
  const holder = range.commonAncestorContainer.ownerDocument!.createElement("div");
  holder.appendChild(range.cloneContents());
  for (const el of holder.querySelectorAll(CHROME)) el.remove();
  for (const el of holder.querySelectorAll("[data-sl], [data-el]")) {
    el.removeAttribute("data-sl");
    el.removeAttribute("data-el");
  }
  const html = DOMPurify.sanitize(holder.innerHTML, {
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form"],
    FORBID_ATTR: ["srcset", "formaction"],
  });
  return { html, text: plainText(holder, insidePre(range)) };
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Source line span of a top-level block, or null if it is unmapped (raw HTML,
 *  the frontmatter table). Fenced code carries the attributes on its <code>. */
function lineSpan(block: Element): [number, number] | null {
  const holder = block.hasAttribute("data-sl") ? block : block.querySelector("[data-sl]");
  if (!holder) return null;
  const start = Number(holder.getAttribute("data-sl"));
  const end = Number(holder.getAttribute("data-el"));
  return Number.isInteger(start) && Number.isInteger(end) ? [start, end] : null;
}

/** Blocks the selection covers entirely come back as their exact source lines.
 *  A block it only partly covers comes back as the selected plain text:
 *  inline syntax cannot be recovered for half a paragraph, and returning the
 *  whole paragraph would copy more than was selected. */
export function selectionToMarkdown(range: Range, root: HTMLElement, source: string): string {
  const lines = source.split(/\r?\n/);
  const parts: string[] = [];

  for (const block of root.children) {
    if (!range.intersectsNode(block)) continue;

    const bounds = block.ownerDocument.createRange();
    bounds.selectNodeContents(block);
    const clipped = range.cloneRange();
    if (clipped.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) {
      clipped.setStart(bounds.startContainer, bounds.startOffset);
    }
    if (clipped.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) {
      clipped.setEnd(bounds.endContainer, bounds.endOffset);
    }
    const selectedText = plainText(clipped.cloneContents(), insidePre(clipped));
    if (!selectedText) continue;

    const span = lineSpan(block);
    const whole = normalize(selectedText) === normalize(plainText(block));
    if (span && whole) {
      parts.push(lines.slice(span[0], span[1]).join("\n").replace(/\s+$/, ""));
    } else {
      parts.push(selectedText);
    }
  }
  return parts.join("\n\n");
}
