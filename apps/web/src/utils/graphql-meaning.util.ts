/**
 * What a GraphQL document means, as a comparable string (#1220): a Format
 * may change only what GraphQL ignores. Whitespace, commas and `#` comments
 * are insignificant, so they're dropped; every other character is kept in
 * order. A string keeps its raw text, and a block string is reduced to its
 * value (GraphQL's BlockStringValue: the common indent and blank first and
 * last lines removed), because a printer may re-indent a block string
 * without changing it, but must not change its value. The adversarial walk
 * found prettier dropping a block string line's trailing space.
 */

/** GraphQL's BlockStringValue over a block string's raw content. */
export function blockStringValue(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/);
  let common: number | null = null;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    const indent = line.length - line.replace(/^[ \t]+/, "").length;
    if (indent < line.length && (common === null || indent < common)) {
      common = indent;
    }
  }
  if (common) {
    for (let i = 1; i < lines.length; i += 1) {
      lines[i] = lines[i]!.slice(common);
    }
  }
  const blank = (line: string) => /^[ \t]*$/.test(line);
  while (lines.length > 0 && blank(lines[0]!)) lines.shift();
  while (lines.length > 0 && blank(lines[lines.length - 1]!)) lines.pop();
  return lines.join("\n").replace(/\\"""/g, '"""');
}

export function graphqlMeaning(text: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (text.startsWith('"""', i)) {
      let j = i + 3;
      while (j < text.length && !text.startsWith('"""', j)) {
        j += text.startsWith('\\"""', j) ? 4 : 1;
      }
      out.push(`\u0001B${blockStringValue(text.slice(i + 3, j))}\u0001`);
      i = j + 3;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"' && text[j] !== "\n") {
        j += text[j] === "\\" ? 2 : 1;
      }
      out.push(`\u0001S${text.slice(i + 1, j)}\u0001`);
      i = j + 1;
    } else if (c === "#") {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i += 1;
    } else if (/[\s,\uFEFF]/.test(c)) {
      i += 1;
    } else {
      out.push(c);
      i += 1;
    }
  }
  return out.join("");
}
