/**
 * How a stored file is opened for viewing. Shared by the server, which sends
 * the bytes, and the browser, which frames them.
 */

/** What an uploaded HTML file may do once it is shown as a page. The token that
 *  matters is the one left out: without `allow-same-origin` the page runs in an
 *  origin of its own, so its scripts can use neither the reader's session nor
 *  anything else of the portal's. Never add it. */
export const PAGE_SANDBOX =
  "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads";

/** Whether a file, by its path or its bare extension, is a page to render. */
export function isHtmlFile(src: string): boolean {
  return /(^|\.)html?$/i.test(src);
}

/** The address that shows a stored file instead of downloading it. HTML has one
 *  of its own, because `?view=1` answers its source and is cached for a year. */
export function fileViewHref(src: string): string {
  if (src.startsWith("/img/")) return src;
  return `${src}?view=${isHtmlFile(src) ? "page" : "1"}`;
}
