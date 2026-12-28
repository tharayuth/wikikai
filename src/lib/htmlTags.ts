/**
 * The start tags of an HTML page, in one pass over it. Regular expressions looking
 * for `<script …>` start over at every `<script`, so a page made for it can keep
 * them busy for minutes. Here each character is read once or twice, whatever the page.
 */

export interface HtmlTag {
  /** Lower case. */
  name: string;
  /** Names in lower case. The first of two with the same name counts, as in a browser. */
  attrs: ReadonlyMap<string, string>;
  /** Where the tag ends, just after its `>`. */
  end: number;
  /** What is inside a script, style, textarea or title, which hold no tags. */
  text: string | null;
}

const RAW = new Set(["script", "style", "textarea", "title"]);
const TAG_NAME = /[a-z][^\s/>]*/iy;
const BETWEEN = /[\s/]*/y;
const SPACES = /\s*/y;
const ATTR_NAME = /=?[^\s/>=]*/y;
const BARE_VALUE = /[^\s>]*/y;

function read(pattern: RegExp, html: string, at: number): string {
  pattern.lastIndex = at;
  return pattern.exec(html)?.[0] ?? "";
}

/** Ends early where the page breaks off inside a tag, a comment or a script, since a
 *  browser drops those too. */
export function* htmlTags(html: string): Generator<HtmlTag> {
  let at = 0;
  while ((at = html.indexOf("<", at)) !== -1) {
    const name = read(TAG_NAME, html, at + 1).toLowerCase();
    if (!name) {
      const next = html[at + 1];
      const comment = html.startsWith("<!--", at);
      if (next !== "!" && next !== "/" && next !== "?") {
        at++;
        continue;
      }
      const close = comment ? html.indexOf("-->", at + 4) : html.indexOf(">", at);
      if (close === -1) return;
      at = close + (comment ? 3 : 1);
      continue;
    }

    const attrs = new Map<string, string>();
    at += 1 + name.length;
    for (;;) {
      at += read(BETWEEN, html, at).length;
      if (at >= html.length) return;
      if (html[at] === ">") break;
      const attr = read(ATTR_NAME, html, at).toLowerCase();
      at += attr.length;
      let value = "";
      const equals = at + read(SPACES, html, at).length;
      if (html[equals] === "=") {
        at = equals + 1;
        at += read(SPACES, html, at).length;
        const quote = html[at];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, at + 1);
          if (close === -1) return;
          value = html.slice(at + 1, close);
          at = close + 1;
        } else {
          value = read(BARE_VALUE, html, at);
          at += value.length;
        }
      }
      if (!attrs.has(attr)) attrs.set(attr, value);
    }
    const end = ++at;

    let text: string | null = null;
    if (RAW.has(name)) {
      const closing = new RegExp(`</${name}(?=[\\s/>])`, "gi");
      closing.lastIndex = end;
      const found = closing.exec(html);
      if (!found) return;
      text = html.slice(end, found.index);
      at = found.index;
    }
    yield { name, attrs, end, text };
  }
}
