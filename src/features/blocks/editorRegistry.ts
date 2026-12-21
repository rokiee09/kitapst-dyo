import type { Editor } from "@tiptap/react";

/** Blok kimliğinden o bloğun yazı editörüne ulaşmak için kayıt. */
const editors = new Map<string, Editor>();

export function registerEditor(blockId: string, editor: Editor) {
  editors.set(blockId, editor);
}

export function unregisterEditor(blockId: string, editor: Editor) {
  if (editors.get(blockId) === editor) editors.delete(blockId);
}

export function editorForBlock(blockId: string | null | undefined): Editor | null {
  if (!blockId) return null;
  const editor = editors.get(blockId);
  return editor && !editor.isDestroyed ? editor : null;
}
