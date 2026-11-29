/**
 * Copy tests: source mapping in render.ts and clipboard extraction in copy.ts,
 * run against the shared jsdom document.
 */
import assert from "node:assert/strict";

import "./setup.mjs";
import { describe, test } from "./runner.mjs";

globalThis.Range = window.Range;

const { render } = await import("../src/render.ts");
const { clampToRoot, copyPayload, selectionToMarkdown, selectionToStyled } = await import(
  "../src/copy.ts"
);
const prefs = await import("../src/prefs.ts");

/** Renders `source` into a fresh root and returns it. */
function mount(source) {
  const root = document.createElement("div");
  root.innerHTML = render(source, "").html;
  document.body.appendChild(root);
  return root;
}

function selectAll(root) {
  const range = document.createRange();
  range.selectNodeContents(root);
  return range;
}

/** Selects from inside `startNode` to inside `endNode` at the given offsets. */
function selectBetween(startNode, startOffset, endNode, endOffset) {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

const SOURCE = [
  "# Title",
  "",
  "Some **bold** text and `code`.",
  "",
  "- one",
  "- two",
  "",
  "```js",
  "const a = 1;",
  "```",
  "",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
].join("\n");

describe("source mapping", () => {
  test("stamps top-level blocks with their source lines", () => {
    const root = mount(SOURCE);
    const spans = [...root.children].map((el) => {
      const holder = el.hasAttribute("data-sl") ? el : el.querySelector("[data-sl]");
      return [holder.getAttribute("data-sl"), holder.getAttribute("data-el")];
    });
    assert.deepEqual(spans, [
      ["0", "1"],
      ["2", "3"],
      ["4", "7"],
      ["7", "10"],
      ["11", "14"],
    ]);
  });

  test("offsets lines past stripped frontmatter", () => {
    const root = mount("---\ntitle: x\n---\n# Heading\n\nBody\n");
    const heading = root.querySelector("h1");
    assert.equal(heading.getAttribute("data-sl"), "3");
  });

  test("leaves raw HTML blocks unmapped", () => {
    const root = mount("<div>raw</div>\n\ntext\n");
    assert.equal(root.children[0].hasAttribute("data-sl"), false);
  });
});

describe("copy as markdown", () => {
  test("a fully selected document returns its source blocks", () => {
    const root = mount(SOURCE);
    const out = selectionToMarkdown(selectAll(root), root, SOURCE);
    assert.equal(
      out,
      [
        "# Title",
        "Some **bold** text and `code`.",
        "- one\n- two",
        "```js\nconst a = 1;\n```",
        "| a | b |\n|---|---|\n| 1 | 2 |",
      ].join("\n\n"),
    );
  });

  test("a partly selected paragraph falls back to the selected text", () => {
    const root = mount(SOURCE);
    const text = root.querySelector("p").firstChild;
    const out = selectionToMarkdown(selectBetween(text, 0, text, 5), root, SOURCE);
    assert.equal(out, "Some");
  });

  test("a range ending mid-block keeps earlier blocks as source", () => {
    const root = mount(SOURCE);
    const para = root.querySelector("p");
    const out = selectionToMarkdown(
      selectBetween(root.querySelector("h1"), 0, para.lastChild, 1),
      root,
      SOURCE,
    );
    assert.equal(out.split("\n\n")[0], "# Title");
  });

  test("excludes the heading permalink glyph", () => {
    const root = mount("## Heading\n");
    const out = selectionToMarkdown(selectAll(root), root, "## Heading\n");
    assert.equal(out, "## Heading");
  });

  test("ignores the code copy button text", () => {
    const root = mount("```\nx\n```\n");
    const out = selectionToMarkdown(selectAll(root), root, "```\nx\n```\n");
    assert.equal(out, "```\nx\n```");
  });

  test("a partial selection inside a code block keeps its line breaks", () => {
    const src = "```\nif x:\n    a = 1\n    b = 2\n```\n";
    const root = mount(src);
    const code = root.querySelector("code").firstChild;
    const text = code.nodeValue;
    const start = text.indexOf("    a");
    const end = text.indexOf("\n", start + 1) + 1 + "    b = 2".length;
    const out = selectionToMarkdown(selectBetween(code, start, code, end), root, src);
    assert.equal(out, "    a = 1\n    b = 2");
  });

  test("unmapped blocks come back as plain text", () => {
    const root = mount("<div>raw</div>\n");
    assert.equal(selectionToMarkdown(selectAll(root), root, "<div>raw</div>\n"), "raw");
  });

  test("handles CRLF sources", () => {
    const src = "# A\r\n\r\ntext\r\n";
    const root = mount(src);
    assert.equal(selectionToMarkdown(selectAll(root), root, src), "# A\n\ntext");
  });
});

describe("copy as styled text", () => {
  test("keeps formatting and drops interface chrome", () => {
    const root = mount("## Heading\n\n```\ncode\n```\n");
    const { html, text } = selectionToStyled(selectAll(root));
    assert.match(html, /<h2/);
    assert.doesNotMatch(html, /heading-anchor|copy-code|data-sl/);
    assert.doesNotMatch(text, /#|Copy/);
    assert.match(text, /Heading/);
    assert.match(text, /code/);
  });

  test("plain text keeps block and table structure", () => {
    const root = mount("para one\n\npara two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
    const { text } = selectionToStyled(selectAll(root));
    assert.match(text, /para one\n\npara two/);
    assert.match(text, /1\t2/);
  });

  test("styled plain text keeps line breaks for a partial code selection", () => {
    const root = mount("```\none\ntwo\n```\n");
    const code = root.querySelector("code").firstChild;
    const { text } = selectionToStyled(selectBetween(code, 0, code, 7));
    assert.equal(text, "one\ntwo");
  });

  test("sanitizes scripts out of the HTML flavor", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p>hi<img src=x onerror=alert(1)></p>";
    const { html } = selectionToStyled(selectAll(root));
    assert.doesNotMatch(html, /onerror/);
  });
});

describe("copy plumbing", () => {
  test("copyPayload dispatches on the format", () => {
    const root = mount("# T\n");
    const range = selectAll(root);
    assert.equal(copyPayload("markdown", range, root, "# T\n").html, undefined);
    assert.ok(copyPayload("styled", range, root, "# T\n").html);
  });

  test("clampToRoot clips a range that starts outside the root", () => {
    const root = mount("text\n");
    const outside = document.createElement("p");
    document.body.prepend(outside);
    const wide = document.createRange();
    wide.setStartBefore(outside);
    wide.setEndAfter(root);
    const clamped = clampToRoot(wide, root);
    assert.ok(root.contains(clamped.startContainer));
  });

  test("clampToRoot returns null for a range elsewhere", () => {
    const root = mount("text\n");
    const other = document.createElement("p");
    other.textContent = "elsewhere";
    document.body.appendChild(other);
    assert.equal(clampToRoot(selectAll(other), root), null);
  });

  test("prefs re-read zoom and theme changed by another window", () => {
    localStorage.setItem("parchment.zoom", "5");
    localStorage.setItem("parchment.theme", "dark");
    prefs.reloadFromStorage();
    prefs.applyZoom();
    prefs.applyTheme();
    assert.equal(document.documentElement.style.getPropertyValue("--zoom"), "1.25");
    assert.equal(document.documentElement.dataset.theme, "dark");
    localStorage.removeItem("parchment.zoom");
    localStorage.removeItem("parchment.theme");
    prefs.reloadFromStorage();
    prefs.applyZoom();
    prefs.applyTheme();
  });

  test("copy format preference defaults to styled and round-trips", () => {
    localStorage.removeItem("parchment.copyFormat");
    assert.equal(prefs.copyFormat(), "styled");
    prefs.setCopyFormat("markdown");
    assert.equal(prefs.copyFormat(), "markdown");
    prefs.setCopyFormat("styled");
    assert.equal(prefs.copyFormat(), "styled");
  });
});
