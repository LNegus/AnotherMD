import { convertFileSrc } from "@tauri-apps/api/core";

import { call } from "./ipc.ts";
import type { ImageURL } from "./editor/index.ts";

// Where the open document's images load from: the app's
// ImageURL hook (src/editor/index.ts), which the engine calls with each
// image's source as markdown means it.
//
// - A local path, relative to the open file's folder (`../` included) or
//   absolute, goes to Rust's `image_file` with the open's id. Rust resolves
//   it against the open file's folder, checks it is an image file, and lets
//   the asset protocol serve that one file until another file is opened, or
//   New pressed (src-tauri/src/images.rs, Images), if the document links to
//   it as an image, or if the file is in the open file's folder or below
//   it, reached without a link, and not hidden: no folder below the open
//   file's, nor the file itself, has a name starting with `.`. It returns
//   the file's path, which `convertFileSrc` turns into the asset protocol's
//   URL for it. The webview never names a file itself: Rust gets the source
//   as the document has it.
// - "The document" is the file as Rust read it or last saved it: Rust
//   doesn't take the webview's word for what it holds. So an image typed
//   since the last save loads straight away if it is in the open file's
//   folder or below it and isn't hidden, but one elsewhere, or hidden
//   (`.assets/a.png`), is refused, and drawn broken, until the next save.
//   An untitled document has no folder, so none of its images load.
//   A save also stops the images the saved document no longer links to from
//   loading, so a URL given before it may now fail, and after a Save As to
//   another folder, the same source names a file in that folder. After a
//   save, src/document.ts has the editor forget every answer and ask again
//   for the images that didn't load (Editor.retryImages()); after a Save
//   As, for every image in view, the loaded ones too.
// - An https: URL loads from the network, if REMOTE_IMAGES is true.
// - Anything else doesn't load: http:, data:, file:, any other scheme, a
//   network path (`//server/share/a.png`), and an empty source. The engine
//   draws those, and images that fail to load, broken.
//
// The CSP's `img-src` (src-tauri/tauri.conf.json) allows the same: 'self',
// the asset protocol's two origins, and https: while REMOTE_IMAGES is true.

/**
 * Whether https: images load. Remote images are a choice that can be
 * reversed: set this to false and take `https:` out of `img-src` in
 * src-tauri/tauri.conf.json. e2e/csp.spec.ts fails if the two disagree.
 */
export const REMOTE_IMAGES = true;

/** What an image's source names, if it may load. */
export type ImageSource =
  | { kind: "local"; path: string }
  | { kind: "remote"; url: string }
  | null;

/**
 * What `src`, an image's source as markdown means it, names: a local path,
 * an https: URL (only while REMOTE_IMAGES is true), or null for anything
 * that mustn't load. A single letter before the `:` is a Windows drive
 * (`C:\pics\a.png`), not a scheme.
 */
export function imageSource(src: string): ImageSource {
  if (src === "" || /^[\\/]{2}/.test(src)) return null;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]+):/.exec(src);
  if (!scheme) return { kind: "local", path: src };
  if (!REMOTE_IMAGES || scheme[1].toLowerCase() !== "https") return null;
  return URL.canParse(src) ? { kind: "remote", url: new URL(src).href } : null;
}

/**
 * The hook for a document Rust opened or started: `openId` is the id
 * `open_file` or `new_file` gave it. Once another file has been opened, or
 * New pressed, Rust refuses its local images.
 */
export function tauriImageURL(openId: number): ImageURL {
  return async (src) => {
    const source = imageSource(src);
    if (!source) return null;
    if (source.kind === "remote") return source.url;
    const path = await call<string>("image_file", {
      openId,
      reference: source.path,
    });
    return convertFileSrc(path);
  };
}
