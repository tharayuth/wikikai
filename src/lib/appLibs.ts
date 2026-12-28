/**
 * The libraries an app can import by name (see store/apps.ts). One table for the
 * bundler (scripts/build-app-lib.ts), the import map added to every HTML page,
 * and the check that runs when an app is saved.
 *
 * Files are named by major version. One that has shipped must stay, or the apps
 * that use it stop working: to move to a new major, add a row for it beside the
 * old one, with the old package kept under an npm alias.
 */
export const APP_LIB_PATH = "/app-lib/";

export interface AppLib {
  /** What an app writes in its import. */
  specifier: string;
  file: string;
  /** Module source, given to the bundler. Left out when another row builds the file. */
  source?: string;
  /** A CommonJS package, whose names have to be listed to be importable one by one. */
  commonjs?: boolean;
}

const withDefault = (pkg: string): string =>
  `export * from ${JSON.stringify(pkg)}; import * as all from ${JSON.stringify(pkg)}; export default all;`;

export const APP_LIBS: readonly AppLib[] = [
  { specifier: "react", file: "react@18.js", commonjs: true },
  { specifier: "react/jsx-runtime", file: "react-jsx-runtime@18.js", commonjs: true },
  { specifier: "react-dom", file: "react-dom@18.js", commonjs: true },
  { specifier: "react-dom/client", file: "react-dom-client@18.js", commonjs: true },
  {
    specifier: "@xyflow/react",
    file: "react-flow@13.js",
    // Its styles come with it. First in <head>, so an app's own rules win. The layer
    // order puts them over Tailwind's reset, which would take the borders off nodes,
    // and under its utilities. The last rule makes it follow the page's colour scheme,
    // not the reader's system, or it turns dark on a page that stays white.
    source: `import css from "@xyflow/react/dist/style.css";
      const style = document.createElement("style");
      style.textContent = "@layer theme, base, xyflow, components, utilities;" + css +
        "@layer xyflow { .react-flow { color-scheme: inherit } }";
      document.head.prepend(style);
      export * from "@xyflow/react";
      export { ReactFlow as default } from "@xyflow/react";`,
  },
  // The usual way to load those styles, which a browser cannot import by itself.
  { specifier: "@xyflow/react/dist/style.css", file: "react-flow@13.js" },
  { specifier: "echarts", file: "echarts@6.js", source: withDefault("echarts") },
  { specifier: "d3", file: "d3@7.js", source: withDefault("d3") },
  { specifier: "mermaid", file: "mermaid@11.js", source: `export { default } from "mermaid";` },
];

/** A script tag, not an import: it has to run before the page is drawn. */
export const TAILWIND_FILE = "tailwind@4.js";

/** Holds the id of a build of the libraries, beside them. */
export const BUILD_ID_FILE = "build-id";

/**
 * The address of every library, by the name an app imports it with. The build id is
 * in each one because a library file loads others whose names change with every
 * build: a copy kept by a browser or a CDN would ask for files that are gone.
 */
export function appImports(buildId = ""): Record<string, string> {
  const query = buildId && `?v=${buildId}`;
  return Object.fromEntries(APP_LIBS.map((lib) => [lib.specifier, APP_LIB_PATH + lib.file + query]));
}
