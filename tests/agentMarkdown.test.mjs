import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { agentFences, lastBlock, safeMarkdownHref } from "../src/lib/agentMarkdown.ts";

function render(content, streaming = false) {
  return renderToStaticMarkup(createElement(
    Markdown,
    { remarkPlugins: [remarkGfm, [agentFences, { streaming }]] },
    content,
  ));
}

const PROPOSAL = '```braid-token-proposal\n{"format":"shadcn-css-vars","mappings":[]}\n```';

test("hides token proposals and keeps the rest of the answer", () => {
  const html = render(`# Resumo\n\n~~Antigo~~\n\n\`\`\`tsx\nexport const a = 1;\n\`\`\`\n\n${PROPOSAL}\n\n| Token |\n| --- |\n| \`--primary\` |`);
  assert.match(html, /<h1>Resumo<\/h1>/);
  assert.match(html, /<del>Antigo<\/del>/);
  assert.match(html, /export const a = 1;/);
  assert.match(html, /<td><code>--primary<\/code><\/td>/);
  assert.doesNotMatch(html, /shadcn-css-vars/);
});

test("hides token proposals inside lists and quotes", () => {
  const item = `1. ${PROPOSAL.replaceAll("\n", "\n   ")}\n2. Fim`;
  const quote = `> ${PROPOSAL.replaceAll("\n", "\n> ")}\n\nFim`;
  for (const content of [item, quote]) {
    assert.doesNotMatch(render(content), /shadcn-css-vars/);
    assert.match(render(content), /Fim/);
  }
});

test("hides a block that is still arriving and shows it once the answer ends", () => {
  for (const content of [
    "Pronto!\n\n```ts\nconst partial = true;",
    "1. Pronto!\n   ```ts\n   const partial = true;",
    "> Pronto!\n> ~~~ts\n> const partial = true;",
    "Pronto!\n\n````md\n```ts\nconst partial = true;\n```",
  ]) {
    assert.doesNotMatch(render(content, true), /partial/, content);
    assert.match(render(content, true), /Pronto!/, content);
    assert.match(render(content), /const partial = true;/, content);
  }
});

test("shows closed and indented blocks while the answer is still arriving", () => {
  for (const content of [
    "```ts\nconst whole = 1;\n```",
    "> ```ts\n> const whole = 1;\n> ```",
    "- ```ts\n  const whole = 1;\n  ```\n",
    "Assim:\n\n    const whole = 1;",
    "```ts\r\nconst whole = 1;\r\n```",
  ]) assert.match(render(content, true), /const whole = 1;/, content);
});

test("never shows the start of a token proposal that was cut short", () => {
  for (const content of ["Pronto!\n\n```braid-token-propo", 'Pronto!\n\n```braid-token-proposal\n{"mappings":[']) {
    for (const streaming of [true, false]) assert.equal(render(content, streaming).trim(), "<p>Pronto!</p>");
  }
});

test("hides the blocks of a task, also while they are arriving", () => {
  for (const content of [
    'Pronto!\n\n```braid-context\n[{"file":"Telas.fig","nodeId":"1:1"}]\n```',
    'Pronto!\n\n```braid-context\n[{"file":"Telas.fig"',
    "Pronto!\n\n```braid-cont",
    "Pronto!\n\n```braid-commit\nAdd login form\n```",
    "Pronto!\n\n```braid-commit\nAdd login form",
    "Pronto!\n\n```braid-com",
  ]) {
    for (const streaming of [true, false]) assert.equal(render(content, streaming).trim(), "<p>Pronto!</p>", content);
  }
});

test("reads the last closed block as the backend does, and hides it", () => {
  const block = "```braid-context\nLAYER\n```";
  const indented = (by) => block.replaceAll(/^/gm, " ".repeat(by));
  for (const content of [
    block, block.replaceAll("\n", "\r\n"), block.replaceAll("```", "~~~"), block.replaceAll("```", "`````"), indented(2),
    `1. Veja:\n${indented(3)}`, `Veja:\n\n${indented(4)}`, `Veja:\n${indented(4)}`, `\`\`\`ts\ncode\n\`\`\`\n${block}`,
    // The closing fence of a block that opens on the line of the item.
    `- \`\`\`ts\n  code\n  \`\`\`\n\n${block}`,
  ]) {
    assert.equal(lastBlock(content, "braid-context")?.text.trim(), "LAYER", content);
    assert.doesNotMatch(render(content), /LAYER/, content);
  }
  // An example, and not a block of the answer.
  for (const content of [`\`\`\`\`md\n${block}\n\`\`\`\``, `~~~\n${block}\n~~~`, `\`\`\`\`\n${block}\n\`\`\`\``]) {
    assert.equal(lastBlock(content, "braid-context"), null, content);
    assert.match(render(content), /LAYER/, content);
  }
  assert.equal(lastBlock("```braid-context\nLAYER", "braid-context"), null);
  assert.equal(lastBlock(`${block}\n\`\`\`braid-context\nNEW\n\`\`\`\n\`\`\`braid-context\nOPEN`, "braid-context").text, "NEW\n");
});

test("keeps the text after blocks opened in a list item or shown as an indented example", () => {
  assert.match(render("1. ```bash\n   npm i\n   ```\n2. Rode o projeto.\n\nFim."), /Rode o projeto\.[\s\S]*Fim\./);
  assert.match(render("Exemplo:\n\n    ```ts\n\nFim."), /Fim\./);
});

test("keeps the blank lines of the code", () => {
  assert.match(render("```py\na = 1\n\n\n\nb = 2\n```"), /a = 1\n\n\n\nb = 2/);
});

test("safeMarkdownHref allows only http, https, and mailto URLs", () => {
  assert.equal(safeMarkdownHref("https://example.com/docs?a=1#top"), "https://example.com/docs?a=1#top");
  assert.equal(safeMarkdownHref("http://localhost:5173/checkout"), "http://localhost:5173/checkout");
  assert.equal(safeMarkdownHref("mailto:suporte@example.com"), "mailto:suporte@example.com");
  assert.equal(safeMarkdownHref("javascript:alert(1)"), null);
  assert.equal(safeMarkdownHref("JAVASCRIPT:alert(1)"), null);
  assert.equal(safeMarkdownHref("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(safeMarkdownHref("file:///etc/passwd"), null);
  assert.equal(safeMarkdownHref("/relative/path"), null);
  assert.equal(safeMarkdownHref("#anchor"), null);
  assert.equal(safeMarkdownHref(""), null);
  assert.equal(safeMarkdownHref(undefined), null);
});

test("typeset.css keeps zero-specificity layered rules and streaming-safe selectors", () => {
  const indexCss = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  const typesetCss = readFileSync(new URL("../src/typeset.css", import.meta.url), "utf8");
  const agentCss = readFileSync(new URL("../src/agent/agent.css", import.meta.url), "utf8");

  assert.match(indexCss, /@import\s+"tailwindcss";[\s\S]*@import\s+"\.\/typeset\.css";/);
  assert.match(typesetCss, /@layer\s+components\s*\{/);
  for (const token of [
    "--typeset-size",
    "--typeset-leading",
    "--typeset-flow",
    "--typeset-font-body",
    "--typeset-font-heading",
    "--typeset-font-mono",
    ".not-typeset",
    "[data-not-typeset]",
    "margin-block-start",
    "border-block-start",
  ]) {
    assert.ok(typesetCss.includes(token), `expected ${token} in src/typeset.css`);
  }

  // Strip comments before checking for forward-looking selectors that break streaming stability.
  const uncomment = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const cleanTypeset = uncomment(typesetCss);
  for (const forbidden of [":last-child", ":has(", ":empty", "margin-bottom", "margin-block-end"]) {
    assert.ok(!cleanTypeset.includes(forbidden), `unexpected ${forbidden} in src/typeset.css`);
  }

  const chatLayer = uncomment(agentCss).match(/@layer\s+components\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(chatLayer.includes(".typeset-chat"), "expected .typeset-chat in @layer components");
  for (const forbidden of [":last-child", ":has(", ":empty"]) {
    assert.ok(!chatLayer.includes(forbidden), `unexpected ${forbidden} in .typeset-chat layer`);
  }
});
