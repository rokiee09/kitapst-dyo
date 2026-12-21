import { Heading, ImageIcon, Type } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEditorStore } from "@/stores/editorStore";
import type { BlockType } from "@/types/domain";

const STARTERS: { type: BlockType; label: string; icon: typeof Type }[] = [
  { type: "paragraph", label: "Metin", icon: Type },
  { type: "heading", label: "Başlık", icon: Heading },
  { type: "image", label: "Görsel", icon: ImageIcon },
];

/** Boş sayfada gösterilen sade başlangıç satırı. */
export function EmptyPageStart() {
  return (
    <div className="flex h-12 items-center gap-2 rounded-lg border border-dashed border-[#d6d0c4] px-3">
      <span className="mr-1 text-xs text-[#5b6578]">Boş sayfa — ekleyin:</span>
      {STARTERS.map(({ type, label, icon: Icon }) => (
        <Button key={type} size="sm" variant="paper" onClick={() => void useEditorStore.getState().addBlock(type)}>
          <Icon size={13} />
          {label}
        </Button>
      ))}
    </div>
  );
}
