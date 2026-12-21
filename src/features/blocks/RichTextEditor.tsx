import { useEffect, useLayoutEffect } from "react";
import type { JSONContent } from "@tiptap/react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyleKit } from "@tiptap/extension-text-style";
import { registerEditor, unregisterEditor } from "@/features/blocks/editorRegistry";
import { useSlashCommands } from "@/features/editor/SlashCommandMenu";
import { useEditorStore } from "@/stores/editorStore";

let carriedFocus: { blockId: string; from: number; to: number; at: number } | null = null;

interface RichTextEditorProps {
  blockId: string;
  content: JSONContent;
  editable?: boolean;
  placeholder?: string;
}

export function RichTextEditor({
  blockId,
  content,
  editable = true,
  placeholder = "Yazmaya başlayın…",
}: RichTextEditorProps) {
  const updateBlockLocal = useEditorStore((state) => state.updateBlockLocal);
  const scheduleSave = useEditorStore((state) => state.scheduleSave);
  const setActiveEditor = useEditorStore((state) => state.setActiveEditor);
  const locateQuery = useEditorStore((state) => state.locateQuery);
  const focusRequested = useEditorStore((state) => state.focusBlockId === blockId);

  const editor = useEditor({
    immediatelyRender: false,
    editable,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: false,
        underline: false,
      }),
      Underline,
      Link.configure({
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
      }),
      Placeholder.configure({
        placeholder: editable ? `${placeholder}  (/ ile blok ekle)` : placeholder,
      }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      TextStyleKit,
    ],
    content,
    editorProps: {
      attributes: {
        class: "tiptap",
      },
    },
    onUpdate: ({ editor: current }) => {
      const block = useEditorStore.getState().blocks.find((item) => item.id === blockId);
      if (!block) return;
      const data = { ...(block.data as Record<string, unknown>), content: current.getJSON() };
      updateBlockLocal(blockId, { data });
      scheduleSave(blockId);
    },
    onFocus: ({ editor: current }) => {
      setActiveEditor(current);
      useEditorStore.getState().selectBlock(blockId);
    },
  });

  const slashMenu = useSlashCommands(editable ? editor : null, blockId);

  useEffect(() => {
    if (editor) registerEditor(blockId, editor);
    return () => {
      if (editor) unregisterEditor(blockId, editor);
      if (useEditorStore.getState().activeEditor === editor) {
        setActiveEditor(null);
      }
    };
  }, [editor, blockId, setActiveEditor]);

  useEffect(() => {
    if (!editor || !editable || !focusRequested) return;
    editor.commands.focus("end");
    // Blok sayfa yerleşimiyle yeniden kurulursa imleç yeni kuruluma da geçsin diye istek kısa süre açık kalır.
    window.setTimeout(() => useEditorStore.getState().clearFocusRequest(blockId), 400);
  }, [editor, editable, focusRequested, blockId]);

  // Yazarken blok başka sayfaya geçerse editör yeniden kurulur; imleç ve seçim yeni kuruluma taşınır.
  useLayoutEffect(() => {
    if (!editor || !editable) return;
    if (carriedFocus && carriedFocus.blockId === blockId && Date.now() - carriedFocus.at < 1500) {
      const { from, to } = carriedFocus;
      carriedFocus = null;
      const max = editor.state.doc.content.size;
      editor
        .chain()
        .focus()
        .setTextSelection({ from: Math.min(from, max), to: Math.min(to, max) })
        .run();
    }
    return () => {
      if (editor.isDestroyed || !editor.isFocused) return;
      const { from, to } = editor.state.selection;
      carriedFocus = { blockId, from, to, at: Date.now() };
    };
  }, [editor, editable, blockId]);

  useEffect(() => {
    if (!editor || !locateQuery || locateQuery.blockId !== blockId) return;
    selectExcerpt(editor, locateQuery.query);
    editor.chain().focus().scrollIntoView().run();
  }, [editor, blockId, locateQuery]);

  return (
    <>
      <EditorContent editor={editor} />
      {slashMenu}
    </>
  );
}

function selectExcerpt(editor: Editor, query: string) {
  const needle = query.replace(/…$/u, "").trim();
  if (!needle) return;
  const folded = needle.toLocaleLowerCase("tr-TR");
  let from = -1;
  let to = -1;
  editor.state.doc.descendants((node, pos) => {
    if (from >= 0 || !node.isText || !node.text) return;
    let index = node.text.indexOf(needle);
    if (index < 0) index = node.text.toLocaleLowerCase("tr-TR").indexOf(folded);
    if (index < 0) return;
    from = pos + index;
    to = from + needle.length;
    return false;
  });
  if (from < 0) return;
  const max = editor.state.doc.content.size;
  editor.commands.setTextSelection({ from, to: Math.min(to, max) });
}
