export function normalize(s: string) {
  return s.replace(/\r\n?/g, "\n").normalize("NFC");
}
export function terms(s: string) {
  return (
    s.toLowerCase().match(/[\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*/gu) ??
    ([] as string[])
  );
}
export function split(
  doc: string,
  name: string,
  pages: string[],
  size = 160,
  overlap = 24,
  strategy = "sentence",
) {
  if (
    !Number.isInteger(size) ||
    !Number.isInteger(overlap) ||
    overlap < 0 ||
    size <= overlap ||
    !["sentence", "fixed", "paragraph", "section"].includes(strategy)
  )
    throw Error("chunk settings");
  const chunks: Chunk[] = [];
  pages.forEach((raw, p) => {
    const s = normalize(raw),
      words = [...s.matchAll(/\S+/g)];
    let heading = "",
      cursor = 0;
    const heads = [...s.matchAll(/^#{1,6} +(.+)$/gm)];
    for (let i = 0; i < words.length;) {
      let j = Math.min(words.length, i + size);
      const start = words[i].index;
      while (cursor < heads.length && heads[cursor].index <= start)
        heading = heads[cursor++][1];
      if (
        strategy === "section" &&
        heads[cursor] &&
        heads[cursor].index < words[j - 1].index + words[j - 1][0].length
      ) {
        while (j > i + 1 && words[j - 1].index >= heads[cursor].index) j--;
      } else if (
        j < words.length &&
        ["paragraph", "sentence"].includes(strategy)
      ) {
        for (let b = j; b > i + Math.max(overlap, size / 2); b--) {
          if (
            strategy === "sentence"
              ? /[.!?]$/.test(words[b - 1][0])
              : /\n\s*\n/.test(s.slice(words[b - 1].index, words[b].index))
          ) {
            j = b;
            break;
          }
        }
      }
      const end = words[j - 1].index + words[j - 1][0].length;
      chunks.push({
        id: doc + "_" + chunks.length,
        doc,
        name,
        pos: chunks.length,
        page: p + 1,
        heading,
        start,
        end,
        text: s.slice(start, end),
      });
      if (j === words.length) break;
      i =
        strategy === "section" && words[j].index === heads[cursor]?.index
          ? j
          : Math.max(i + 1, j - overlap);
    }
  });
  return chunks;
}
export type Chunk = {
  id: string;
  doc: string;
  name: string;
  pos: number;
  page: number;
  heading: string;
  start: number;
  end: number;
  text: string;
};
