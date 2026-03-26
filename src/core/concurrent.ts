/**
 * Concurrent task execution utilities.
 *
 * Safe concurrency note: `index++` executes synchronously before each `await`,
 * so within Node.js's single-threaded async model each worker reads a unique
 * index per iteration. This is not "multicore atomic" — it relies on JS's
 * single-threaded event loop (no shared memory between threads).
 */

/**
 * Reject a promise after `ms` milliseconds with a timeout error.
 *
 * @param promise - The promise to race against the timeout.
 * @param ms      - Milliseconds before rejection.
 * @param label   - Optional label for the timeout error message.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, label = 'task'): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`[concurrent] ${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Run an array of async tasks with bounded concurrency, preserving input order.
 *
 * - `concurrency` must be ≥ 1; throws otherwise to prevent silent empty results.
 * - Tasks that throw return `null`; callers should handle nulls and log at the call site.
 *
 * @param items       - Items to process.
 * @param task        - Async function applied to each item. Return `null` to skip.
 * @param concurrency - Max number of tasks running simultaneously (must be ≥ 1).
 * @returns Array of results in the same order as `items`.
 */
export async function runConcurrent<T, R>(
  items: T[],
  task: (item: T) => Promise<R | null>,
  concurrency: number
): Promise<Array<R | null>> {
  if (concurrency < 1) {
    throw new Error(`[runConcurrent] concurrency must be ≥ 1, got ${concurrency}`);
  }
  if (items.length === 0) return [];

  const results: Array<R | null> = new Array(items.length).fill(null);
  let index = 0;

  const worker = async () => {
    while (index < items.length) {
      const i = index++;
      results[i] = await task(items[i]);
    }
  };

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
