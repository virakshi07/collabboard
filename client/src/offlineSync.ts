import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";

export function createOfflinePersistence(
  boardId: string,
  doc: Y.Doc
) {
  const persistence = new IndexeddbPersistence(
    `collabboard-${boardId}`,
    doc
  );

  return persistence;
}