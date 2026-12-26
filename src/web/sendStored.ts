import type { Response } from "express";
import path from "node:path";

/** `Content-Disposition` for a name in any script. */
export function disposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  // encodeURIComponent leaves these alone, and a header value may not hold them.
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/**
 * Stream a stored file, answering range requests: a video can only be seeked,
 * and Safari only plays it, when the server does. Headers already set on `res`
 * (type, disposition, cache) are kept, unless the file cannot be sent: an error
 * must not be cached for a year in place of a good file.
 */
export function sendStored(res: Response, file: string): void {
  // `root` so a dot in the data directory's own path is not taken for a dotfile.
  const options = { root: path.dirname(file), dotfiles: "allow" as const, cacheControl: false };
  res.sendFile(path.basename(file), options, (err?: SendError) => {
    // After the headers are out, an error is the reader closing the tab.
    if (!err || res.headersSent) return;
    const status = err.status ?? 500;
    // eslint-disable-next-line no-console
    if (status >= 500 && err.code !== "ECONNABORTED") console.error(`[wikikai] could not send a stored file`, err);
    for (const header of ABOUT_THE_FILE) res.removeHeader(header);
    // For 416, `Content-Range` with the size the reader should have asked within.
    res.status(status).set(err.headers ?? {}).set("Cache-Control", "no-store").type("text/plain");
    res.send(status === 404 ? "file not found" : status === 416 ? "range not satisfiable" : "could not read the file");
  });
}

const ABOUT_THE_FILE = ["Content-Disposition", "Content-Range", "ETag", "Last-Modified"];

/** What `send` reports: an HTTP status when it has one, else a plain fs error. */
type SendError = NodeJS.ErrnoException & { status?: number; headers?: Record<string, string> };
