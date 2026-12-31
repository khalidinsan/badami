import { storeBlob, storedFileUrl } from "@/lib/storedFiles";
import type { NotesEditor } from "./schema";

export function toDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export interface NewImage {
  name: string;
  read: () => Promise<Blob>;
}
export interface FailedImage extends NewImage {
  error: unknown;
}

// What a block waits for. BlockNote shows the block as busy while it runs `uploadFile`, which
// wants a file at once, and a dropped image still has to be read.
const waiting = new Map<string, NewImage["read"]>();

export const uploadFile = async (file: File, blockId?: string) =>
  toDataUrl(await ((blockId && waiting.get(blockId)?.()) || file));

/** `uploadFile` for an editor that points to a stored file instead of holding it */
export const uploadToStore = async (file: File) => storedFileUrl(await storeBlob(file.name, file));

/** Puts each image in its place at once, and fills it when it is read. One that fails goes away again. */
export async function addImages(editor: NotesEditor, images: NewImage[], onFailed: (image: FailedImage) => void) {
  let after: string = editor.getTextCursorPosition().block.id;
  const added = images.map((image) => {
    const [{ id }] = editor.insertBlocks([{ type: "image", props: { name: image.name } }], after, "after");
    after = id;
    return { image, id };
  });
  // One after another: a big one takes a lot of memory
  for (const { image, id } of added) {
    waiting.set(id, image.read);
    try {
      const url = (await editor.uploadFile!(new File([], image.name), id)) as string;
      if (editor.getBlock(id)) editor.updateBlock(id, { type: "image", props: { url } });
    } catch (error) {
      console.error(`Couldn't read ${image.name}`, error);
      if (editor.getBlock(id)) editor.removeBlocks([id]);
      onFailed({ ...image, error });
    } finally {
      waiting.delete(id);
    }
  }
}
