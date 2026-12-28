import { describe, expect, it } from "vitest";
import { parseCellColorMarker, renderMarkdown } from "../src/render/markdown.js";
import { enumeratePageTasks } from "../src/store/pages.js";

/** What sits between `openTag` and the `</div>` that closes it, or null. */
function divInnerHtml(html: string, openTag: string): string | null {
  const start = html.indexOf(openTag);
  if (start < 0) return null;
  const tags = /<div\b|<\/div>/g;
  tags.lastIndex = start + openTag.length;
  let depth = 1;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    depth += m[0] === "</div>" ? -1 : 1;
    if (depth === 0) return html.slice(start + openTag.length, m.index);
  }
  return null;
}

describe("renderMarkdown", () => {
  it("includes source coordinates for repeated reading blocks", async () => {
    const out = await renderMarkdown("same\n\nsame");
    expect(out).toContain('<p data-source-line="0" data-source-end-line="1">same</p>');
    expect(out).toContain('<p data-source-line="2" data-source-end-line="3">same</p>');
  });

  it("renders basic markdown", async () => {
    const out = await renderMarkdown("# Hello\n\nworld **bold**");
    expect(out).toContain("<h1");
    expect(out).toContain("Hello");
    expect(out).toContain("<strong>bold</strong>");
  });

  it("adds id attributes to headings", async () => {
    const out = await renderMarkdown("## Section One\n\ntext");
    expect(out).toMatch(/<h2[^>]+id="section-one"/);
  });

  it("renders a ```file fence as a download card", async () => {
    const hash = "ab".repeat(32);
    const html = await renderMarkdown(
      "```file\n" +
        JSON.stringify({ src: `/file/${hash}.pdf`, name: "Q3 <report>.pdf", size_bytes: 1536000, mime: "application/pdf", description: "final & signed" }) +
        "\n```\n",
    );
    expect(html).toContain('class="file-block"');
    expect(html).toContain("Q3 &lt;report&gt;.pdf");
    expect(html).toContain("1.5 MB");
    expect(html).toContain(">PDF<");
    expect(html).toContain("final &amp; signed");
    expect(html).toContain(`href="/file/${hash}.pdf" download`);
    expect(html).toContain(`href="/file/${hash}.pdf?view=1" target="_blank" rel="noopener">View`);
    const page = await renderMarkdown("```file\n" + JSON.stringify({ src: `/file/${hash}.html`, name: "a.html" }) + "\n```");
    expect(page).toContain(`href="/file/${hash}.html?view=page"`);
  });

  it("carries the card's display data as attributes for the in-app viewer", async () => {
    const hash = "cd".repeat(32);
    const html = await renderMarkdown(
      "```file\n" + JSON.stringify({ src: `/file/${hash}.http`, name: 'req "x".http', size_bytes: 2048 }) + "\n```\n",
    );
    expect(html).toContain(`data-src="/file/${hash}.http"`);
    expect(html).toContain('data-name="req &quot;x&quot;.http"');
    expect(html).toContain('data-size="2.0 KB"');
    expect(html).toContain('data-type="HTTP"');
    // View is offered on every card; the server decides what can be shown.
    expect(html).toContain("file-card-view");
  });

  it("rejects a file entry whose src is not a store path", async () => {
    const html = await renderMarkdown("```file\n" + JSON.stringify({ src: "/etc/passwd" }) + "\n```\n");
    expect(html).toContain("render-error");
    expect(html).not.toContain('href="/etc/passwd"');
  });

  it("sizes images via title 'WxH' suffix", async () => {
    const out = await renderMarkdown(`![cat](/img/abc.png "300x200")`);
    expect(out).toMatch(/<img[^>]+src="\/img\/abc\.png"/);
    expect(out).toMatch(/style="max-width:300px;max-height:200px;width:auto;height:auto"/);
    // Size hint is consumed — no leftover title attribute
    expect(out).not.toMatch(/title="300x200"/);
  });

  it("sizes images via title 'Wx' (width only)", async () => {
    const out = await renderMarkdown(`![](/img/x.jpg "400x")`);
    expect(out).toMatch(/style="max-width:400px;width:auto;height:auto"/);
    expect(out).not.toMatch(/max-height/);
  });

  it("sizes images via 'h=N' tokens, keeping the rest as caption title", async () => {
    const out = await renderMarkdown(`![photo](/img/y.png "garuda emblem h=200")`);
    expect(out).toMatch(/style="max-height:200px;width:auto;height:auto"/);
    expect(out).toMatch(/title="garuda emblem"/);
  });

  it("leaves images alone when title carries no size hint", async () => {
    const out = await renderMarkdown(`![logo](/img/z.svg "company logo")`);
    expect(out).not.toMatch(/style=/);
    expect(out).toMatch(/title="company logo"/);
  });

  it("renders GFM task list items as checkboxes with per-page index", async () => {
    const out = await renderMarkdown("- [ ] alpha\n- [x] beta\n- [ ] gamma");
    expect(out).toMatch(/<ul[^>]+class="[^"]*contains-task-list/);
    expect(out).toMatch(/<li[^>]+class="[^"]*task-list-item[^"]*"[^>]*>\s*<input[^>]*data-task-index="0"[^>]*>\s*alpha/);
    expect(out).toMatch(/data-task-index="1"[^>]*checked[^>]*>\s*beta/);
    expect(out).toMatch(/data-task-index="2"[^>]*>\s*gamma/);
    // Indices keep counting across separate lists
  });

  it("rewrites <input type=checkbox> inside html-embed with shared index + strips disabled", async () => {
    const md =
      "- [ ] one\n\n```html-embed\n<table><tr><td><input type=\"checkbox\" checked disabled></td></tr><tr><td><input type=\"checkbox\" disabled></td></tr></table>\n```\n\n- [x] two";
    const out = await renderMarkdown(md);
    // GFM tasks get indices 0 and 3 (with html-embed checkboxes taking 1, 2)
    expect(out).toMatch(/data-task-index="0"[^>]*>\s*one/);
    expect(out).toMatch(/data-task-index="1"[^>]*checked/);
    expect(out).toMatch(/data-task-index="2"[^>]*>(?![^<]*checked)/);
    expect(out).toMatch(/data-task-index="3"[^>]*checked[^>]*>\s*two/);
    // disabled is gone everywhere
    expect(out).not.toMatch(/disabled/);
  });

  it("numbers checkboxes exactly like the server's toggle counter", async () => {
    // The UI sends data-task-index to toggle_task, so both sides must see
    // the same boxes in the same order — ordered-list tasks included.
    const md = [
      "1. [ ] ordered one",
      "2. [x] ordered two",
      "- [ ] bullet",
      "- [ ]",
      "- [x]tight",
      "",
      "> - [x] quoted",
      "",
      "| Task | Done |",
      "|---|---|",
      "| a | [ ] |",
    ].join("\n");
    const out = await renderMarkdown(md);
    const rendered = [...out.matchAll(/<input[^>]*data-task-index="(\d+)"[^>]*>/g)].map((m) => ({
      index: Number(m[1]),
      checked: /\bchecked\b/.test(m[0]),
    }));
    const server = enumeratePageTasks(md).map((t) => ({ index: t.task_index, checked: t.checked }));
    expect(server).toEqual(rendered);
    expect(server.map((t) => t.checked)).toEqual([false, true, false, true, false]);
  });

  it("does not treat fenced code block lines as task items", async () => {
    const md = "```md\n- [ ] looks like a task but isn't\n```\n\n- [x] real task";
    const out = await renderMarkdown(md);
    // Only one task-list checkbox should be emitted, index 0
    const matches = out.match(/data-task-index="\d+"/g) ?? [];
    expect(matches).toHaveLength(1);
    expect(matches[0]).toBe('data-task-index="0"');
  });

  it("renders tables", async () => {
    const out = await renderMarkdown("| a | b |\n|---|---|\n| 1 | 2 |");
    expect(out).toContain("<table");
    expect(out).toContain("<th");
    expect(out).toContain("<td");
  });

  it("renders mermaid fence as <pre class=\"mermaid\">", async () => {
    const out = await renderMarkdown(
      "```mermaid\nflowchart LR\n  A --> B\n```",
    );
    expect(out).toContain('<pre class="mermaid">');
    expect(out).toContain("flowchart LR");
  });

  it("escapes HTML inside mermaid content", async () => {
    const out = await renderMarkdown(
      "```mermaid\n</pre><script>alert(1)</script>\n```",
    );
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });

  it("renders chart fence with valid JSON to canvas with escaped data-chart", async () => {
    const cfg = { type: "bar", data: { labels: ["a"], datasets: [{ data: [1] }] } };
    const out = await renderMarkdown(
      "```chart\n" + JSON.stringify(cfg) + "\n```",
    );
    expect(out).toContain('<canvas class="chart"');
    expect(out).toContain('data-chart="');
    // attribute value must not contain raw double quotes that break parsing
    const m = out.match(/data-chart="([^"]+)"/);
    expect(m).not.toBeNull();
    const decoded = m![1]
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");
    expect(JSON.parse(decoded)).toEqual(cfg);
  });

  it("renders chart-grid fence with multiple cards and optional title", async () => {
    const items = [
      { title: "Doughnut", type: "doughnut", data: { labels: ["a"], datasets: [{ data: [1] }] } },
      { type: "bar", data: { labels: ["x"], datasets: [{ data: [2] }] } },
    ];
    const out = await renderMarkdown(
      "```chart-grid\n" + JSON.stringify(items) + "\n```",
    );
    expect(out).toContain('class="chart-grid"');
    // 2 cards, 2 canvases
    expect(out.match(/<canvas/g)?.length).toBe(2);
    expect(out).toContain("Doughnut"); // title rendered for first
    // ensure title isn't smuggled into data-chart of the first
    const m = out.match(/<canvas class="chart" data-chart="([^"]+)"/);
    expect(m).not.toBeNull();
    const decoded = m![1]
      .replace(/&quot;/g, '"').replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    const parsed = JSON.parse(decoded);
    expect(parsed.title).toBeUndefined();
    expect(parsed.type).toBe("doughnut");
  });

  it("shows error on chart-grid non-array", async () => {
    const out = await renderMarkdown("```chart-grid\n{\"type\":\"bar\"}\n```");
    expect(out).toContain("chart-grid error");
    expect(out).not.toContain("<canvas");
  });

  it("shows error message on invalid chart JSON", async () => {
    const out = await renderMarkdown("```chart\n{not json}\n```");
    expect(out).toContain("chart error");
    expect(out).not.toContain("<canvas");
  });

  it("renders stats fence as grid of cards", async () => {
    const stats = [
      { num: "44K", label: "Factories" },
      { num: "164K", label: "Datasets", color: "blue" },
    ];
    const out = await renderMarkdown(
      "```stats\n" + JSON.stringify(stats) + "\n```",
    );
    expect(out).toContain('class="stats-bar"');
    expect(out).toContain("44K");
    expect(out).toContain("Factories");
    expect(out).toContain("164K");
    expect(out).toContain("stat-card");
    // class contains color modifier
    expect(out).toMatch(/stat-card[^"]*\bblue\b/);
  });

  it("renders steps fence with numbered cards and markdown body", async () => {
    const steps = [
      { title: "Step A", body: "Use `code` and **bold**." },
      { title: "Step B", body: "Second.\n\nMulti-paragraph ok." },
      { title: "Step C", body: "Third" },
    ];
    const out = await renderMarkdown("```steps\n" + JSON.stringify(steps) + "\n```");
    expect(out).toContain('class="steps-grid"');
    expect(out.match(/step-card/g)?.length).toBe(3);
    // Auto-numbered 1, 2, 3
    expect(out).toMatch(/<div class="step-num">1<\/div>/);
    expect(out).toMatch(/<div class="step-num">2<\/div>/);
    expect(out).toMatch(/<div class="step-num">3<\/div>/);
    // Markdown rendered (code + bold)
    expect(out).toContain("<code>code</code>");
    expect(out).toContain("<strong>bold</strong>");
  });

  it("honours custom step number when n is provided", async () => {
    const out = await renderMarkdown(
      '```steps\n[{"n": "①", "title": "X", "body": "y"}]\n```',
    );
    expect(out).toContain("①");
  });

  it("shows error on steps non-array", async () => {
    const out = await renderMarkdown('```steps\n{"title":"x"}\n```');
    expect(out).toContain("steps error");
  });

  it("escapes HTML in stats labels", async () => {
    const stats = [{ num: "1", label: "<img src=x onerror=alert(1)>" }];
    const out = await renderMarkdown("```stats\n" + JSON.stringify(stats) + "\n```");
    expect(out).not.toContain("<img src=x");
    expect(out).toContain("&lt;img");
  });

  it("disables raw HTML (security)", async () => {
    const out = await renderMarkdown("<script>alert(1)</script>");
    expect(out).not.toContain("<script>alert(1)</script>");
  });

  it("renders code blocks with shiki highlighting", async () => {
    const out = await renderMarkdown("```js\nconst x = 1;\n```");
    expect(out).toContain("<pre");
    expect(out).toContain("shiki");
  });

  it("renders unknown language code blocks as plain pre/code", async () => {
    const out = await renderMarkdown("```unknownLang999\nhello\n```");
    expect(out).toContain("<pre");
    expect(out).toContain("hello");
  });

  it("centres a paragraph that holds nothing but one image", async () => {
    const solo = await renderMarkdown("![a](/img/x.png)");
    expect(solo).toMatch(/<p class="img-block"[^>]*>/);

    const linked = await renderMarkdown("[![a](/img/x.png)](https://e.com)");
    expect(linked).toMatch(/<p class="img-block"[^>]*>/);
  });

  it("captions a solo image with its alt text, not its title", async () => {
    // alt is the figure's name; the title slot is the longer hover
    // description and must stay a tooltip.
    const out = await renderMarkdown(
      '![Raw API fetch screen](/img/x.png "Pick source, period and scope, then Preview w=720")',
    );
    expect(out).toContain(
      '<span class="block-caption">Raw API fetch screen</span>',
    );
    expect(out).toContain('title="Pick source, period and scope, then Preview"');
    expect(out).toContain("max-width:720px");
    // The long description must not also appear as a caption.
    expect(out).not.toContain('<span class="block-caption">Pick source');
  });

  it("captions a solo image that has alt text and no title", async () => {
    const out = await renderMarkdown("![Raw API fetch screen](/img/x.png)");
    expect(out).toContain(
      '<span class="block-caption">Raw API fetch screen</span>',
    );
  });

  it("shows no caption when there is no alt text", async () => {
    const titled = await renderMarkdown('![](/img/x.png "Just a tooltip")');
    expect(titled).not.toContain("block-caption");
    expect(titled).toContain('title="Just a tooltip"');

    const bare = await renderMarkdown("![](/img/x.png)");
    expect(bare).not.toContain("block-caption");
  });

  it("leaves an inline image uncaptioned however it is labelled", async () => {
    // A caption block mid-sentence would break the prose it belongs to.
    const out = await renderMarkdown('before ![Label](/img/x.png "Note") after');
    expect(out).toContain('title="Note"');
    expect(out).toContain('alt="Label"');
    expect(out).not.toContain("block-caption");
  });

  it("leaves an image that sits among text flowing inline", async () => {
    const inline = await renderMarkdown("before ![a](/img/x.png) after");
    expect(inline).not.toContain("img-block");

    // Two images side by side is a row, not the solo figure case.
    const pair = await renderMarkdown("![a](/img/x.png) ![b](/img/y.png)");
    expect(pair).not.toContain("img-block");
  });

  it("renders a diagram at the height recorded on its annotation", async () => {
    const out = await renderMarkdown(
      "```mermaid {@31 h=320}\nflowchart LR\n  A-->B\n```",
    );
    expect(out).toContain('class="rich-block-mermaid block-sized"');
    expect(out).toContain('style="--block-h:320px"');
    expect(out).toContain('data-block-id="31"');
    // The annotation itself is consumed, never echoed into the page.
    expect(out).not.toContain("h=320}");
  });

  it("keeps caption and height together on one annotation", async () => {
    const out = await renderMarkdown(
      '```mermaid {@32 "API → DB" h=240}\nflowchart LR\n  A-->B\n```',
    );
    expect(out).toContain('style="--block-h:240px"');
    expect(out).toContain("API → DB");
  });

  it("leaves a diagram with no recorded height unsized", async () => {
    const out = await renderMarkdown(
      "```mermaid {@33}\nflowchart LR\n  A-->B\n```",
    );
    expect(out).toContain('class="rich-block-mermaid"');
    expect(out).not.toContain("block-sized");
    expect(out).not.toContain("--block-h");
  });

  it("still recognises a block carrying the retired width token", async () => {
    // A short-lived build wrote display widths as a bare `NNNpx`. The id has
    // to keep resolving — a token the parser choked on would take the whole
    // annotation with it — while the width itself goes unused.
    const out = await renderMarkdown(
      '```mermaid {@34 "Kept" 640px}\nflowchart LR\n  A-->B\n```',
    );
    expect(out).toContain('data-block-id="34"');
    expect(out).toContain("Kept");
    expect(out).not.toContain("block-sized");
    expect(out).not.toContain("640px");
  });

  it("attaches data-block-id to a table when followed by a {@N} paragraph", async () => {
    const out = await renderMarkdown(
      "| a | b |\n|---|---|\n| 1 | 2 |\n\n{@77}",
    );
    expect(out).toMatch(/<table[^>]+data-block-id="77"/);
    // The annotation paragraph must not leak into the rendered output
    expect(out).not.toContain("{@77}");
  });

  it("converts `[ ]`/`[x]` at the start of a table cell to clickable checkboxes", async () => {
    const out = await renderMarkdown(
      "| Step | Done |\n|------|------|\n| Build | [x] |\n| Ship | [ ] |\n",
    );
    expect(out).toMatch(
      /<td[^>]*>\s*<input type="checkbox"[^>]*data-task-index="0"[^>]*checked/,
    );
    expect(out).toMatch(
      /<td[^>]*>\s*<input type="checkbox"[^>]*data-task-index="1"(?![^>]*checked)/,
    );
    // Raw `[ ]` / `[x]` should not survive in the cell text
    expect(out).not.toMatch(/>\s*\[\s*\]\s*</);
    expect(out).not.toMatch(/>\s*\[x\]\s*</);
  });

  it("converts `[ ]`/`[x]` anywhere in a table cell (not just at the start)", async () => {
    const out = await renderMarkdown(
      "| Note | OK |\n|------|----|\n| Step 1 [x] more | [ ] |\n",
    );
    // Mid-cell [x] gets converted to checkbox idx=0 (left-most in source)
    expect(out).toMatch(/<input type="checkbox"[^>]*data-task-index="0"[^>]*checked/);
    // Right cell [ ] is idx=1
    expect(out).toMatch(/<input type="checkbox"[^>]*data-task-index="1"(?![^>]*checked)/);
    // The literal `[x]` text must NOT survive
    expect(out).not.toContain("[x] more");
    // But the surrounding text does
    expect(out).toMatch(/Step 1\s*<input/);
    expect(out).toMatch(/<\/?input[^>]*>\s*more/);
  });

  it("leaves `[xyz]` and markdown links alone — only `[ ]`/`[x]`/`[X]` become checkboxes", async () => {
    const out = await renderMarkdown(
      "| Cell |\n|------|\n| see [link](http://x) and [abc] |\n",
    );
    expect(out).not.toMatch(/<input type="checkbox"/);
    expect(out).toContain("[abc]");
    expect(out).toContain('href="http://x"');
  });

  it("renders block-caption div for a fenced rich block with a quoted caption", async () => {
    const out = await renderMarkdown(
      '```stats {@77 "Q1 KPIs at a glance"}\n[{"num":"42","label":"answer"}]\n```',
    );
    expect(out).toMatch(
      /<div class="block-caption">Q1 KPIs at a glance<\/div>/,
    );
    // Caption should NOT survive as literal text in the fence info / cards
    expect(out).not.toContain("{@77");
  });

  // Inside the grid the caption is one more grid item, and auto-fit puts it
  // in the next free cell — beside the last card, not under the block.
  it.each([
    ["stats", "stats-bar", '[{"num":"42","label":"answer"}]'],
    ["steps", "steps-grid", '[{"title":"one"}]'],
    ["chart-grid", "chart-grid", '[{"type":"bar","data":{"labels":["x"],"datasets":[{"data":[1]}]}}]'],
    ["images", "image-grid", '[{"src":"/img/a.png","alt":"a"},{"src":"/img/b.png","alt":"b"}]'],
  ])("renders the %s caption under its grid, not inside it", async (fence, gridClass, body) => {
    const out = await renderMarkdown(
      "```" + fence + ' {@77 "Under the grid"}\n' + body + "\n```",
    );
    const grid = divInnerHtml(out, `<div class="${gridClass}">`);
    expect(grid).not.toBeNull();
    expect(grid).not.toContain("block-caption");
    const block = divInnerHtml(out, '<div class="grid-block" data-block-id="77">');
    expect(block).toContain('<div class="block-caption">Under the grid</div>');
  });

  it("renders block-caption div on a markdown table with caption annotation", async () => {
    const out = await renderMarkdown(
      '| a | b |\n|---|---|\n| 1 | 2 |\n\n{@88 "Sample 2-row table"}',
    );
    expect(out).toMatch(
      /<div class="block-caption">Sample 2-row table<\/div>/,
    );
    expect(out).not.toContain("{@88");
  });

  it("escapes HTML in block-caption text", async () => {
    const out = await renderMarkdown(
      '```mermaid {@99 "Architecture: <api> → DB"}\nflowchart TD\nA --> B\n```',
    );
    expect(out).toContain(
      '<div class="block-caption">Architecture: &lt;api&gt; → DB</div>',
    );
  });

  it("wraps the annotated table with a positioning container + block badge", async () => {
    const out = await renderMarkdown(
      "| a | b |\n|---|---|\n| 1 | 2 |\n\n{@88}",
    );
    // Wrapper opens before the table and closes after, with the badge inside.
    expect(out).toMatch(
      /<div class="table-wrap">\s*<table[^>]+data-block-id="88"[\s\S]*?<\/table>\s*<button[^>]+class="block-badge"[^>]+data-block-id="88"[^>]*>@88<\/button>\s*<\/div>/,
    );
  });

  it("renders a stray {@N} as a normal paragraph when not preceded by a table", async () => {
    const out = await renderMarkdown("Just some text.\n\n{@42}");
    expect(out).toContain("{@42}");
    expect(out).not.toMatch(/data-block-id="42"/);
  });

  it("wraps annotated `text` code fences in rich-block-code with badge", async () => {
    const out = await renderMarkdown(
      "```text {@101}\nhello world\n```",
    );
    expect(out).toMatch(
      /<div class="rich-block-code language-text"[^>]+data-block-id="101"/,
    );
    expect(out).toMatch(/<code[^>]+data-block-id="101"/);
    expect(out).toMatch(
      /<button[^>]+class="block-badge"[^>]+data-block-id="101"[^>]*>@101<\/button>/,
    );
  });

  it("wraps annotated `typescript` code fences in rich-block-code with badge", async () => {
    const out = await renderMarkdown(
      "```typescript {@102}\nconst x: number = 1;\n```",
    );
    expect(out).toMatch(
      /<div class="rich-block-code language-typescript"[^>]+data-block-id="102"/,
    );
    expect(out).toMatch(/<code[^>]+data-block-id="102"/);
    expect(out).toMatch(/data-block-id="102"[^>]*>@102/);
  });

  it("wraps annotated `bash` code fences in rich-block-code with badge", async () => {
    const out = await renderMarkdown(
      "```bash {@103}\necho hello\n```",
    );
    expect(out).toMatch(
      /<div class="rich-block-code language-bash"[^>]+data-block-id="103"/,
    );
    expect(out).toMatch(/<code[^>]+data-block-id="103"/);
    expect(out).toMatch(/data-block-id="103"[^>]*>@103/);
  });

  it("does NOT wrap `python` code fences in rich-block-code (not in allow-list)", async () => {
    const out = await renderMarkdown(
      "```python {@104}\nprint('hi')\n```",
    );
    // No code wrapper, no badge — python falls through the standard
    // highlight path with the `{@104}` info stripped.
    expect(out).not.toMatch(/rich-block-code/);
    expect(out).not.toMatch(/class="block-badge"[^>]+data-block-id="104"/);
  });
});

describe("buildToc", () => {
  it("extracts h2 and h3 with ids in order", async () => {
    const { buildToc } = await import("../src/render/markdown.js");
    const md = "# Title\n## First\nx\n### Sub\ny\n## Second\nz";
    const toc = buildToc(md);
    expect(toc).toEqual([
      { level: 2, id: "first", text: "First" },
      { level: 3, id: "sub", text: "Sub" },
      { level: 2, id: "second", text: "Second" },
    ]);
  });

  it("returns empty array when no headings", () => {
    return import("../src/render/markdown.js").then(({ buildToc }) => {
      expect(buildToc("just text")).toEqual([]);
    });
  });
});

describe("```secret fence", () => {
  const env = {
    v: 1,
    label: "prod <DB> pass",
    hint: "the usual & one",
    iter: 600000,
    salt: "c2FsdHNhbHRzYWx0c2FsdA==",
    iv: "aXZpdml2aXZpdml2",
    ct: "Y2lwaGVydGV4dA==",
  };

  it("renders a small locked button carrying the envelope for the client", async () => {
    const html = await renderMarkdown("```secret {@7}\n" + JSON.stringify(env) + "\n```\n");
    expect(html).toContain('class="secret-block"');
    expect(html).toContain('data-block-id="7"');
    expect(html).toContain('<button type="button" class="secret-btn"');
    expect(html).toContain("prod &lt;DB&gt; pass");
    expect(html).toContain('data-hint="the usual &amp; one"');
    expect(html).toMatch(/data-secret="[^"]*&quot;ct&quot;:&quot;Y2lwaGVydGV4dA==&quot;/);
    expect(html).not.toContain("<script");
  });

  it("falls back to a generic label and accepts an array of envelopes", async () => {
    const { label: _l, hint: _h, ...bare } = env;
    const html = await renderMarkdown("```secret\n" + JSON.stringify([bare, env]) + "\n```\n");
    expect(html.match(/class="secret-btn"/g)).toHaveLength(2);
    expect(html).toContain("Secret");
  });

  it("reports a malformed body inline instead of throwing", async () => {
    const html = await renderMarkdown("```secret\n{ nope\n```\n");
    expect(html).toContain('class="render-error"');
    expect(html).toContain("secret error");
    const bad = await renderMarkdown("```secret\n" + JSON.stringify({ v: 1, salt: "a" }) + "\n```\n");
    expect(bad).toContain("secret error");
    expect(bad).toContain("missing");
  });
});

describe("table cell colours", () => {
  const table = (rows: string[]) =>
    renderMarkdown(["| A | B |", "|---|:-:|", ...rows].join("\n"));

  it("turns a leading {bg=… fg=…} marker into classes and strips it", async () => {
    const out = await table(["| {bg=green} ok | {bg=red fg=red} **Fail** |"]);
    expect(out).toMatch(/<td class="cell-bg-green"[^>]*>ok<\/td>/);
    expect(out).toContain('class="cell-bg-red cell-fg-red"');
    expect(out).toContain("<strong>Fail</strong>");
    expect(out).not.toContain("{bg=");
  });

  it("keeps alignment and works in header cells", async () => {
    const out = await renderMarkdown("| {bg=blue} H | {color=gray} C |\n|---|:-:|\n| a | b |");
    expect(out).toContain('<th class="cell-bg-blue"');
    expect(out).toMatch(/<th style="text-align:center" class="cell-fg-gray"[^>]*>C<\/th>/);
  });

  it("leaves unknown keys, unknown colours and other braces as text", async () => {
    const out = await table(["| {id} | {ok: true} |", "| {bg=pink} x | {size=big} y |"]);
    for (const lit of ["{id}", "{ok: true}", "{bg=pink} x", "{size=big} y"]) expect(out).toContain(lit);
    expect(out).not.toContain("cell-");
  });

  it("only applies at the start of a cell and keeps checkboxes working", async () => {
    const out = await table(["| done {bg=green} | {fg=blue} [x] shipped |"]);
    expect(out).toContain("done {bg=green}");
    expect(out).toContain('class="cell-fg-blue"');
    expect(out).toContain('data-task-index="0" checked');
  });

  it("parses the marker grammar", () => {
    expect(parseCellColorMarker("{bg=amber fg=red}  rest")).toEqual({
      classes: ["cell-bg-amber", "cell-fg-red"],
      length: 19,
    });
    expect(parseCellColorMarker("{fg=red color=red} x")?.classes).toEqual(["cell-fg-red"]);
    expect(parseCellColorMarker("{bg=Green} x")).toBeNull();
    expect(parseCellColorMarker("{} x")).toBeNull();
  });
});

describe("table cell line breaks", () => {
  const table = (rows: string[]) =>
    renderMarkdown(["| A | B |", "|---|---|", ...rows].join("\n"));

  it("turns every <br> spelling in a cell into a real line break", async () => {
    const out = await table([
      "| a<br>b | c<br/>d |",
      "| e<br />f | g</br>h |",
      "| i<BR>j | k <br> l |",
    ]);
    expect(out).not.toContain("&lt;");
    for (const pair of ["a<br>\nb", "c<br>\nd", "e<br>\nf", "g<br>\nh", "i<br>\nj", "k<br>\nl"]) {
      expect(out).toContain(pair);
    }
  });

  it("turns an encoded newline (&#10; / &NewLine;) into a line break", async () => {
    const out = await table(["| a&#10;b | c&NewLine;d |"]);
    expect(out).toContain("a<br>\nb");
    expect(out).toContain("c<br>\nd");
  });

  it("works in header cells and next to inline markup and checkboxes", async () => {
    const out = await renderMarkdown(
      "| Head<br>two |\n|---|\n| **bold**<br>[x] done<br>`code` |",
    );
    expect(out).toContain("Head<br>\ntwo");
    expect(out).toContain("<strong>bold</strong><br>\n");
    expect(out).toContain('data-task-index="0" checked');
    expect(out).toContain("<code>code</code>");
  });

  it("leaves <br> literal inside code spans and outside tables", async () => {
    const out = await table(["| `a<br>b` | x |"]);
    expect(out).toContain("<code>a&lt;br&gt;b</code>");
    const para = await renderMarkdown("plain a<br>b");
    expect(para).toContain("a&lt;br&gt;b");
  });

  it("does not treat other tags as breaks", async () => {
    const out = await table(["| <brx> | <b>r</b> |"]);
    expect(out).toContain("&lt;brx&gt;");
    expect(out).toContain("&lt;b&gt;r&lt;/b&gt;");
  });

  describe("app blocks", () => {
    const app = (body: string, info = "app"): Promise<string> =>
      renderMarkdown("```" + info + "\n" + body + "\n```", {
        app: (id) => (id === 12 ? { name: 'A "b"', src: "/app/12/key/", href: "/app/12" } : null),
      });

    it("runs the app in a sandboxed frame, at the height asked for", async () => {
      const html = await app('{"src":"/app/12","height":300}', 'app {@7 "Flow"}');
      expect(html).toContain('<div class="app-embed" data-block-id="7" style="--block-h:300px">');
      expect(html).toMatch(/<iframe class="app-frame" src="\/app\/12\/key\/" title="A &quot;b&quot;" loading="lazy" sandbox="allow-scripts /);
      expect(html).not.toContain("allow-same-origin");
      expect(html).toContain('<div class="block-caption">Flow</div>');
      expect(html).toContain('<a href="/app/12" target="_blank" rel="noopener">Open ↗</a>');
    });

    it("keeps the height sensible, and lets a dragged one win", async () => {
      expect(await app('{"src":"/app/12"}')).toContain("--block-h:480px");
      expect(await app('{"src":"/app/12","height":9999}')).toContain("--block-h:1600px");
      expect(await app('{"src":"/app/12","height":"x"}')).toContain("--block-h:480px");
      expect(await app('{"src":"/app/12","height":300}', "app {@7 h=640}")).toContain("--block-h:640px");
    });

    it("says so when the reader cannot have the app, or the block is wrong", async () => {
      expect(await app('{"src":"/app/13"}')).toContain("This app is not available here.");
      expect(await app('{"src":"/app/13"}')).not.toContain("<iframe");
      for (const bad of ["{", "null", "[]", '{"src":"https://x.test/app/12"}', '{"src":"/app/12/key/"}']) {
        expect(await app(bad), bad).toContain("render-error");
      }
      expect(await renderMarkdown('```app\n{"src":"/app/12"}\n```')).toContain('<a href="/app/12" target="_blank" rel="noopener">Open app 12 ↗</a>');
    });
  });
});
