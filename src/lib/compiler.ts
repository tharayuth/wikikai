import { stop } from "esbuild";

/**
 * esbuild works in a process of its own. Code nested deep enough ends that process,
 * and from then on esbuild refuses everything, for every app. So jobs take turns,
 * and one that ends the process or runs too long only fails itself: the process is
 * replaced before the next job.
 */

const LIMIT_MS = 10_000;

let last: Promise<unknown> = Promise.resolve();

export function runCompiler<T>(job: () => Promise<T>): Promise<T> {
  const mine = last.then(() => oneJob(job));
  last = mine.catch(() => undefined);
  return mine;
}

async function oneJob<T>(job: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), LIMIT_MS);
  });
  try {
    return await Promise.race([job(), late]);
  } catch (e) {
    // What esbuild finds wrong with the code comes as a list. Anything else is the process.
    if (Array.isArray((e as { errors?: unknown }).errors)) throw e;
    await stop();
    throw new Error("the code is too large or too deeply nested to compile");
  } finally {
    clearTimeout(timer);
  }
}
