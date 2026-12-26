import type { ProjectFile } from "../store/api";

/** The server's limit for one file. */
export const UPLOAD_MAX_BYTES = 50 * 1024 * 1024;

export interface UploadResult {
  file: ProjectFile & { path: string };
  /** The project already had this content; `file` is where it was. */
  existing: boolean;
}

/** Upload one file as the raw body. XHR, since fetch cannot report how much has
 *  been sent. Always `octet-stream`: the server's JSON parser would swallow a
 *  `.json` file sent under its own type. */
export function uploadProjectFile(opts: {
  projectId: number;
  folderId: number | null;
  file: File;
  onProgress: (fraction: number) => void;
}): Promise<UploadResult> {
  const params = new URLSearchParams({ name: opts.file.name });
  if (opts.folderId !== null) params.set("folder", String(opts.folderId));
  return new Promise((resolve, reject) => {
    if (opts.file.size > UPLOAD_MAX_BYTES) {
      reject(new Error(`over ${UPLOAD_MAX_BYTES / 1024 / 1024} MB`));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/projects/${opts.projectId}/files?${params}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new Error("the connection was lost"));
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // A proxy's error page, for example.
      }
      if (xhr.status === 200 || xhr.status === 201) {
        resolve(body as UploadResult);
        return;
      }
      const message = (body as { error?: unknown } | null)?.error;
      reject(new Error(typeof message === "string" ? message : `HTTP ${xhr.status}`));
    };
    xhr.send(opts.file);
  });
}

/** The files of a drop, and whether folders had to be left out: a browser hands a
 *  dropped folder over as an empty file that cannot be read. */
export function droppedFiles(data: DataTransfer): { files: File[]; skippedFolders: boolean } {
  const files: File[] = [];
  let skippedFolders = false;
  for (const item of Array.from(data.items)) {
    if (item.kind !== "file") continue;
    if (item.webkitGetAsEntry?.()?.isDirectory) {
      skippedFolders = true;
      continue;
    }
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return { files, skippedFolders };
}

/** Run `work` over `items`, a few at a time. `work` handles its own errors. */
export async function inBatches<T>(items: readonly T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) await work(next);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}
