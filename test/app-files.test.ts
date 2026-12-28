import { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { stop } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { checkApp } from "../src/lib/appCheck.js";
import { compileScript, findAppFile, serveAppFile, withImportMap } from "../src/lib/appFiles.js";
import * as compiler from "../src/lib/compiler.js";
import { htmlTags } from "../src/lib/htmlTags.js";

const filesOf = (files: Record<string, string>): Map<string, Buffer> =>
  new Map(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]));
const check = (files: Record<string, string>): Promise<string[]> => checkApp(filesOf(files));
const served = async (name: string, text: string): Promise<{ type: string; body: string }> => {
  const { type, body } = await serveAppFile(name, Buffer.from(text));
  return { type, body: body.toString() };
};

describe("finding the file an address means", () => {
  const has = (name: string) => ["index.html", "sub/index.html", "Button.jsx", "lib/index.ts", "a.js"].includes(name);
  it.each([
    ["", "index.html"],
    ["sub/", "sub/index.html"],
    ["a.js", "a.js"],
    ["Button", "Button.jsx"],
    ["lib", "lib/index.ts"],
    ["b.js", null],
    ["nothing", null],
  ])("%s → %s", (wanted, found) => {
    expect(findAppFile(wanted, has)).toBe(found);
  });
});

describe("the import map", () => {
  const importsIn = (html: string) => JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)![1]).imports;

  it("comes first in the head, so it is there before any module", () => {
    const html = withImportMap('<!doctype html><html><head lang="x"><script type="module">1</script></head></html>');
    expect(html).toMatch(/^<!doctype html><html><head lang="x"><script type="importmap">/);
    expect(importsIn(html).echarts).toBe("/app-lib/echarts@6.js");
  });

  it("keeps the doctype first in a page without a head", () => {
    expect(withImportMap("<head></head>", "abc123")).toContain('"echarts":"/app-lib/echarts@6.js?v=abc123"');
    expect(withImportMap("<!doctype html><p>x")).toMatch(/^<!doctype html><script type="importmap">.*<\/script><p>x$/);
    expect(withImportMap("<header>x</header>")).toMatch(/^<script type="importmap">.*<\/script><header>x/);
  });

  it("extends the page's own map, which wins", () => {
    const html = withImportMap('<head><script type="importmap">{"imports":{"three":"https://x.test/$&.js","react":"/mine.js"},"scopes":{}}</script></head>');
    expect(html.match(/importmap/g)).toHaveLength(1);
    expect(importsIn(html)).toMatchObject({ three: "https://x.test/$&.js", react: "/mine.js", d3: "/app-lib/d3@7.js" });
    expect(html).toContain('"scopes":{}');
  });

  it("leaves a map it cannot read alone", () => {
    const html = '<head><script type="importmap">{oops</script></head>';
    expect(withImportMap(html)).toBe(html);
  });
});

describe("serving a file", () => {
  it("compiles JSX and TypeScript", async () => {
    const jsx = await served("app.jsx", 'export const A = () => <p className="x">hi</p>;');
    expect(jsx.type).toBe("text/javascript; charset=utf-8");
    expect(jsx.body).toContain('from "react/jsx-runtime"');
    expect((await served("a.ts", "export const n: number = 1;")).body).toBe("export const n = 1;\n");
  });

  it("shows a script that cannot be compiled as an error in the page", async () => {
    const { type, body } = await served("app.jsx", "const a = <p>");
    expect(type).toContain("javascript");
    expect(body).toContain("app.jsx");
    expect(body).toContain("throw new SyntaxError");
  });

  it("does not touch the bytes of a page in an old encoding, or claim it is UTF-8", async () => {
    const thai = Buffer.from([0xa1, 0xd2, 0xc3]);
    const { type, body } = await serveAppFile("index.html", Buffer.concat([Buffer.from("<head></head>"), thai]));
    expect(type).toBe("text/html");
    expect(body.subarray(-3).equals(thai)).toBe(true);
    expect((await served("index.html", "<p>ไทย")).type).toBe("text/html; charset=utf-8");
  });

  it("gives plain types to the rest", async () => {
    expect((await served("a.css", "")).type).toBe("text/css; charset=utf-8");
    expect((await served("data.json", "{}")).type).toBe("application/json; charset=utf-8");
    expect((await served("logo.svg", "<svg/>")).type).toBe("image/svg+xml; charset=utf-8");
    expect((await served("a.png", "x")).type).toBe("image/png");
    expect((await served("a.weird", "x")).type).toBe("application/octet-stream");
  });
});

describe("checking an app", () => {
  it("finds nothing wrong with a working one", async () => {
    expect(
      await check({
        "index.html": `<!doctype html><head><link rel="stylesheet" href="style.css"><link rel=icon href="data:,">
          <script src="/app-lib/tailwind@4.js"></script><script type="module" src="./app.jsx?v=1"></script>
          <script src="https://cdn.x.test/a.js"></script><!-- <script src="gone.js"></script> --></head>
          <img src="/img/abc.png"><a href="#top">x</a><script type="application/json">{"a":</script>`,
        "style.css": "p{}",
        "app.jsx": 'import React, { useState } from "react";\nimport "@xyflow/react/dist/style.css";\nimport Button from "./ui/Button";\nimport x from "https://esm.sh/x";\nconst m = import("mermaid");\nexport default () => <Button/>;',
        "ui/Button.tsx": 'import type { ReactNode } from "react";\nimport { n } from "../data/n.js";\nexport default function Button(p: { c?: ReactNode }) { return <b>{n}</b>; }',
        "data/n.js": "export const n = 1;",
      }),
    ).toEqual([]);
  });

  it("names the file and line of a syntax error, in a script and in a page", async () => {
    const problems = await check({
      "index.html": "<!doctype html>\n<p>\n<script>\nlet a = 1;\nlet b = ;\n</script>",
      "app.jsx": "const a = 1;\nconst b = <p>;\n",
    });
    expect(problems.sort()).toEqual([expect.stringMatching(/^app\.jsx:3: /), expect.stringMatching(/^index\.html:5: /)]);
  });

  it("finds imports and links that lead nowhere", async () => {
    const problems = await check({
      "index.html": '<script src="gone.js"></script><img src="/logo.png"><script type="module">import "./also-gone.js"</script>',
      "app.js": 'import _ from "lodash";\nimport "./style.css";\nimport d from "../outside.js";',
      "style.css": "",
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        "index.html: gone.js is not in the app",
        expect.stringMatching(/^index\.html: \/logo\.png starts with "\/", .*Use \.\/logo\.png/),
        expect.stringMatching(/^index\.html:1: \.\/also-gone\.js is not in the app/),
        expect.stringMatching(/^app\.js:1: "lodash" is not a built-in library.*https:\/\/esm\.sh\/lodash/),
        expect.stringMatching(/^app\.js:2: \.\/style\.css cannot be imported\. Link it from the HTML/),
        expect.stringMatching(/^app\.js:3: \.\.\/outside\.js is not in the app/),
      ]),
    );
    expect(problems).toHaveLength(6);
  });

  it("knows what a page's own import map adds", async () => {
    const app = { "index.html": '<script type="importmap">{"imports":{"three":"https://x.test/three.js","three/":"https://x.test/"}}</script>', "a.js": 'import "three"; import "three/addons/a.js";' };
    expect(await check(app)).toEqual([]);
  });

  it("says that Babel in the page does not run", async () => {
    expect(await check({ "index.html": '<script type="text/babel">const a = <p/>;</script>' })).toEqual([expect.stringMatching(/text\/babel.*\.jsx/)]);
  });

  it("does not mind a library's own wrapper, or bytes that are not text", async () => {
    expect(
      await check({ "index.html": "", "lib.js": '(function(f){typeof exports==="object"?module.exports=f(require("jquery")):f(window.$)})(function(){});' }),
    ).toEqual([]);
    expect(await checkApp(new Map([["index.html", Buffer.from("")], ["a.js", Buffer.from([0, 1, 2])]]))).toEqual([]);
  });

  it("counts the lines of a script from the top of its page", async () => {
    const problems = await check({ "index.html": "<p>\n<!--\n<script>bad(</script>\n-->\n<script>let a = 1;</script>\n\n<script>\nlet b = ;\n</script>" });
    expect(problems).toEqual(['index.html:8: Unexpected ";"']);
  });

  it("does not take a tag inside a script for one of the page", async () => {
    expect(await check({ "index.html": `<script>const row = '<img src="gone.png">';</script><textarea><img src="x.png"></textarea>` })).toEqual([]);
  });

  it("lists only so many", async () => {
    const problems = await check({ "index.html": Array.from({ length: 30 }, (_, i) => `<img src="${i}.png">`).join("") });
    expect(problems).toHaveLength(21);
    expect(problems.at(-1)).toBe("… and 10 more");
  });
});

describe("reading the tags of a page", () => {
  const tags = (html: string) => [...htmlTags(html)].map((t) => [t.name, Object.fromEntries(t.attrs), t.text]);

  it("reads them as a browser does", () => {
    expect(tags(`<!doctype html><P Class=a id='b "c' hidden data-x = "1>2"/><br/>1 < 2 <b>x</b><a href=x/y>`)).toEqual([
      ["p", { class: "a", id: 'b "c', hidden: "", "data-x": "1>2" }, null],
      ["br", {}, null],
      ["b", {}, null],
      ["a", { href: "x/y" }, null],
    ]);
    expect(tags(`<img src="a" src="b"><header><head>`)).toEqual([["img", { src: "a" }, null], ["header", {}, null], ["head", {}, null]]);
  });

  it("skips comments and what is inside scripts", () => {
    expect(tags(`<!-- <i> --><script type=module>a < b; "<u>"; "</scripty>"</SCRIPT ><title><b></title><s>`)).toEqual([
      ["script", { type: "module" }, `a < b; "<u>"; "</scripty>"`],
      ["title", {}, "<b>"],
      ["s", {}, null],
    ]);
  });

  it("stops where the page breaks off", () => {
    for (const cut of ["<!-- <i>", "<b title='x>", "<b x", "<script>let a", "</b", "<"]) expect(tags(`<p>${cut}`)).toEqual([["p", {}, null]]);
  });
});

describe("files made to be slow", () => {
  const MB = 1024 * 1024;

  it.each(["<script ", "<script>", "<script type=importmap>", "<head ", "<!--", "<!", "</a", "<img ", "<img src=x>", "<a '", '<a b="', "<", " ", "<style></style ", "<title>"])(
    "serves and checks a page of %j without a stop",
    async (part) => {
      const html = part.repeat(Math.floor(MB / part.length));
      const started = performance.now();
      withImportMap(html);
      await check({ "index.html": html });
      // A pattern that starts over at every tag takes minutes here.
      expect(performance.now() - started).toBeLessThan(5000);
    },
    15_000,
  );

  it("checks a page of many small scripts", async () => {
    const problems = await check({ "index.html": "<script>let a=</script>\n".repeat(20_000) });
    expect(problems[0]).toContain("only the first 100 scripts");
    expect(problems).toHaveLength(21);
  });

  it("compiles again after the compiler's process has died", async () => {
    // Code nested deep enough does this, but takes a gigabyte of memory to do it.
    const started: ChildProcess[] = [];
    const proto = ChildProcess.prototype as unknown as { spawn: (...args: unknown[]) => unknown };
    const real = proto.spawn;
    const spy = vi.spyOn(proto, "spawn").mockImplementation(function (this: ChildProcess, ...args) {
      started.push(this);
      return real.apply(this, args);
    });
    await stop();
    await compileScript("a.ts", "1");
    spy.mockRestore();
    const exited = once(started[0], "exit");
    started[0].kill("SIGKILL");
    await exited;

    const [failed, next] = await Promise.all([serveAppFile("a.jsx", Buffer.from("1")), serveAppFile("b.jsx", Buffer.from("let b"))]);
    expect(failed.failed).toBe(true);
    expect(failed.body.toString()).toContain("too deeply nested");
    expect(next).toEqual({ type: "text/javascript; charset=utf-8", body: Buffer.from("let b;\n") });
  });

  it("does not fail the save when the scripts cannot be checked", async () => {
    const job = vi.spyOn(compiler, "runCompiler").mockRejectedValueOnce(new Error("no luck"));
    expect(await check({ "index.html": "<script>let a</script>" })).toEqual(["the scripts were not checked: no luck"]);
    job.mockRestore();
  });
});
