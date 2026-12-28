# Apps

An app is a set of files with an `index.html`. It has a fixed link (`/app/12`), is listed in
the project's Files, and can be shown in any page. Relative addresses between its files work:
`./app.jsx`, `data/rates.json`.

## What the sandbox blocks

It runs without the reader's login, in an origin of its own.

- No `localStorage`, `sessionStorage`, cookies or IndexedDB: using them throws. Keep state in
  variables. What a reader types is gone on reload.
- No WikiKai data or API. Put the data it needs in a file and `fetch("./data.json")`.
- Links to other pages need `target="_blank"`.

## Built-in libraries

Import them by name in a module script or a script file. Only what an app imports is loaded.

| Import | Library |
|---|---|
| `import * as echarts from "echarts"` | ECharts 6 |
| `import * as d3 from "d3"` | D3 7 |
| `import mermaid from "mermaid"` | Mermaid 11 |
| `import { useState } from "react"`, `import { createRoot } from "react-dom/client"` | React 18 |
| `import { ReactFlow, Background } from "@xyflow/react"` | React Flow 13, styles included. Light or dark follows the page's `color-scheme`; `forceColorMode` replaces `colorMode` |
| `<script src="/app-lib/tailwind@4.js"></script>` in `<head>` | Tailwind 4 |

Anything else: import it by address, such as `https://esm.sh/three@0.170`. For one that uses
React, add `?external=react,react-dom` so there is a single React. Then it needs the internet to open.

`.jsx`, `.ts` and `.tsx` files are compiled for you. JSX inside an HTML file is not, and there is
no `text/babel`. Styles are linked from the HTML, not imported.

## Size and look

- It is shown at the height in its fence (120 to 1600) and at any width, down to a phone's. Use
  a fluid layout, and `height: 100vh` for one that should fill its frame.
- Set a background and a text colour, for both themes if you use `prefers-color-scheme`.
- Pictures: upload them, then use the `/img/…` address. The file then counts as used by the app.

## In a page

```app
{"src": "/app/12", "height": 480}
```

## Template: one file

`index.html`

    <!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Monthly orders</title>
      <style>
        body { margin: 0; background: #fff; color: #1f2937; font: 16px/1.5 system-ui, sans-serif }
        #chart { height: 100vh }
      </style>
    </head>
    <body>
      <div id="chart"></div>
      <script type="module">
        import * as echarts from "echarts";
        const chart = echarts.init(document.getElementById("chart"));
        chart.setOption({
          tooltip: { trigger: "axis" },
          xAxis: { type: "category", data: ["Jan", "Feb", "Mar"] },
          yAxis: { type: "value" },
          series: [{ type: "bar", data: [120, 200, 150] }],
        });
        addEventListener("resize", () => chart.resize());
      </script>
    </body>
    </html>

## Template: React

`index.html`

    <!doctype html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Checkout flow</title>
      <script src="/app-lib/tailwind@4.js"></script>
    </head>
    <body class="bg-white text-gray-900">
      <div id="root"></div>
      <script type="module" src="./app.jsx"></script>
    </body>
    </html>

`app.jsx`

    import { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { ReactFlow, Background, Controls } from "@xyflow/react";

    const nodes = [
      { id: "cart", position: { x: 0, y: 0 }, data: { label: "Cart" } },
      { id: "pay", position: { x: 0, y: 120 }, data: { label: "Payment" } },
    ];
    const edges = [{ id: "e", source: "cart", target: "pay", animated: true }];

    function App() {
      const [picked, setPicked] = useState(null);
      return (
        <div className="h-screen flex flex-col">
          <p className="p-3">{picked ? `Step: ${picked}` : "Click a step"}</p>
          <div className="flex-1">
            <ReactFlow defaultNodes={nodes} defaultEdges={edges} fitView
              onNodeClick={(_, node) => setPicked(node.data.label)}>
              <Background /><Controls />
            </ReactFlow>
          </div>
        </div>
      );
    }

    createRoot(document.getElementById("root")).render(<App />);

## Changing it

`edit_app` with `replace` sends only the text that changes. Send related changes in one call:
each call is one version, and readers see every version.
