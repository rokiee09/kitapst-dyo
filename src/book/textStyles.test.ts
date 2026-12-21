import { describe, expect, it } from "vitest";
import { mergeBookExtras } from "@/book/textStyles";

describe("mergeBookExtras", () => {
  it("ilk bölüm otomatik ekleme ve paylaşım alanlarını okur", () => {
    const extras = mergeBookExtras({
      autoFrontMatterOnFirstChapter: true,
      sharedFrontMatterChapterIds: ["ch-2", "", 3, "ch-3"],
    });
    expect(extras.autoFrontMatterOnFirstChapter).toBe(true);
    expect(extras.sharedFrontMatterChapterIds).toEqual(["ch-2", "ch-3"]);
  });
});
