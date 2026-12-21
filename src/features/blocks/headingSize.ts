import { editorForBlock } from "@/features/blocks/editorRegistry";
import { useEditorStore } from "@/stores/editorStore";
import type { ContentBlock } from "@/types/domain";
import { emptyDoc } from "@/utils/tiptap";

export type HeadingLevel = 1 | 2 | 3;

/** Başlık boyutu verilebilen blok türleri. */
export function canBeHeading(block: Pick<ContentBlock, "type"> | null | undefined) {
  return block?.type === "paragraph" || block?.type === "heading" || block?.type === "unorderedList";
}

/**
 * Bloğu seçilen başlık düzeyine çevirir; düzey verilmezse düz metne döndürür.
 * İşlem bloğun kendi editörüyle yapılır, böylece içerik başka bloktan taşınmaz.
 */
export function applyHeadingSize(blockId: string, level: HeadingLevel | undefined) {
  const store = useEditorStore.getState();
  const target = store.blocks.find((block) => block.id === blockId);
  if (!target || !canBeHeading(target)) return false;
  const blockEditor = editorForBlock(blockId);
  const data = { ...((target.data as Record<string, unknown> | null) ?? {}) };
  if (level) data.level = level;
  else delete data.level;
  data.content = blockEditor?.getJSON() ?? data.content ?? emptyDoc();
  const type = level ? ("heading" as const) : target.type === "heading" ? ("paragraph" as const) : target.type;
  const blocks = store.blocks.map((block) =>
    block.id === blockId
      ? {
          ...block,
          type,
          data,
          style: {
            ...block.style,
            headingSize: level,
            listMarker: level ? undefined : block.style.listMarker,
          },
        }
      : block,
  );
  useEditorStore.setState({ blocks, saveStatus: "idle" });
  if (level) {
    blockEditor?.chain().focus().liftListItem("listItem").setHeading({ level }).run();
  } else {
    blockEditor?.chain().focus().setParagraph().run();
  }
  void useEditorStore.getState().flushSave(blockId);
  return true;
}
