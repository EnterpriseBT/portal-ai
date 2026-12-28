/**
 * Reads the comments and the code tokens of a JS/TS source separately, using
 * TypeScript's own parser, so a `//` inside a string is never taken for a
 * comment (#1451). Shared by the checks that care about one or the other.
 */

import ts from "typescript";

const parse = (text, file) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

const isJsDoc = (node) =>
  node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode;

/** Calls `visit` on every token, in source order. JSDoc is a comment, not code. */
function eachToken(source, visit) {
  const walk = (node) => {
    if (isJsDoc(node)) return;
    const children = node.getChildren(source);
    if (children.length === 0) visit(node);
    else children.forEach(walk);
  };
  walk(source);
}

/** Every comment in `text`, as `{ pos, text }` in source order. */
export function commentsOf(text, file) {
  const source = parse(text, file);
  const found = new Map();
  const shebang = ts.getShebang(text)?.length ?? 0;
  eachToken(source, (token) => {
    // JSX text has no trivia: `// x` there is content the user sees.
    if (token.kind === ts.SyntaxKind.JsxText) return;
    const at = Math.max(token.getFullStart(), shebang);
    const ranges = [
      ...(ts.getLeadingCommentRanges(text, at) ?? []),
      ...(ts.getTrailingCommentRanges(text, at) ?? []),
    ];
    for (const { pos, end } of ranges) {
      if (pos < token.getStart(source)) found.set(pos, text.slice(pos, end));
    }
  });
  return [...found].sort(([a], [b]) => a - b).map(([pos, body]) => ({ pos, text: body }));
}

const CLOSERS = new Set([
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
  ts.SyntaxKind.GreaterThanToken,
]);

/**
 * The code in `text` with every comment left out, as `{ pos, text }` tokens.
 * Also left out is what can change when a comment goes and Prettier re-runs,
 * without changing the code: the braces of an empty JSX expression, whitespace
 * between JSX elements, and a trailing comma.
 */
export function codeTokensOf(text, file) {
  const source = parse(text, file);
  const tokens = [];
  eachToken(source, (token) => {
    if (ts.isJsxText(token) && token.containsOnlyTriviaWhiteSpaces) return;
    const inEmptyJsx = ts.isJsxExpression(token.parent) && !token.parent.expression;
    const body = token.getText(source);
    if (inEmptyJsx || !body) return;
    // A comma after a comma is a hole in an array, which is code.
    const last = tokens.at(-1);
    if (
      CLOSERS.has(token.kind) &&
      last?.kind === ts.SyntaxKind.CommaToken &&
      tokens.at(-2)?.kind !== ts.SyntaxKind.CommaToken &&
      tokens.at(-2)?.kind !== ts.SyntaxKind.OpenBracketToken
    ) {
      tokens.pop();
    }
    tokens.push({ kind: token.kind, pos: token.getStart(source), text: body });
  });
  return tokens;
}
