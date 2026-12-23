import { invoke, type InvokeArgs } from "@tauri-apps/api/core";

// The page's generation (src-tauri/src/page.rs). Rust keeps running
// when the page loads again (Ctrl+R or F5 in a dev build, or WebView2
// starting its page again after its renderer crashed), and the page that
// went may still have requests on their way, which reach Rust late. So each
// page asks Rust for its generation first (`start_page`), before anything
// else, and sends it with every request after, in the `anothermd-page`
// header: Rust refuses what a page older than the one there now sends, and
// keeps any text it sends in a Recovered copy, so that nothing it does late
// changes what the page there now has. Every command goes through `call()`
// for that, so none can forget it.

/** The header each request carries the page's generation in. */
export const PAGE_HEADER = "anothermd-page";

/** This page's generation, once asked for: asked once, by the first call. */
let generation: Promise<number> | null = null;

/**
 * This page's generation, from Rust (`start_page`): asked once, the first
 * time anything is sent. If asking fails, the next call asks again.
 */
export function pageGeneration(): Promise<number> {
  generation ??= invoke<number>("start_page").catch((err: unknown) => {
    generation = null;
    throw err;
  });
  return generation;
}

/**
 * Invoke Rust's command `cmd`, as `invoke()` does, with this page's
 * generation in the `anothermd-page` header, besides any `headers` given.
 */
export async function call<T>(
  cmd: string,
  args?: InvokeArgs,
  headers: Record<string, string> = {},
): Promise<T> {
  const page = await pageGeneration();
  return invoke<T>(cmd, args, {
    headers: { ...headers, [PAGE_HEADER]: String(page) },
  });
}
