import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { v4 as uuidv4 } from "uuid";
import type { ToolArgs } from "./types";

/** A card nobody answers must not keep watching a file */
const MAX_WAIT = 30 * 60_000;

interface Review<T> {
  /** What the card said about the file */
  preview: T;
  changed: boolean;
  stop: () => void;
}

const reviews = new Map<ToolArgs, Review<unknown>>();

/**
 * Preview a file for an approval card, and watch its content from just before
 * that until `finishReview`.
 */
export async function reviewFile<T>(
  args: ToolArgs,
  path: string,
  load: () => Promise<T>,
): Promise<T> {
  finishReview(args);
  const watchId = uuidv4();
  const review: Review<T | null> = { preview: null, changed: false, stop: () => {} };
  const unlisten = await listen<{ watch_id: string }>("file-watch-changed", ({ payload }) => {
    if (payload.watch_id === watchId) review.changed = true;
  });
  const timer = setTimeout(() => finishReview(args), MAX_WAIT);
  review.stop = () => {
    clearTimeout(timer);
    unlisten();
    invoke("unwatch_file", { watchId }).catch(console.error);
  };
  reviews.set(args, review);
  try {
    await invoke("watch_file", { watchId, path });
    const preview = await load();
    review.preview = preview;
    return preview;
  } catch (err) {
    finishReview(args);
    throw err;
  }
}

/** Rejects when the file is not the one that the user agreed to. */
export async function checkReviewed<T>(args: ToolArgs, load: () => Promise<T>): Promise<void> {
  const again = JSON.stringify(await load());
  const review = reviews.get(args);
  if (!review || review.changed || again !== JSON.stringify(review.preview)) {
    throw new Error("The file was changed while the user was asked. Nothing was imported. Try again.");
  }
}

export function finishReview(args: ToolArgs) {
  reviews.get(args)?.stop();
  reviews.delete(args);
}
