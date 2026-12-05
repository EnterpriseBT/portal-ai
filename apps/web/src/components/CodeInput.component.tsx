/**
 * A textarea that renders its code highlighted, like an editor (#1164).
 * For MUI's `TextField` as `slotProps.input.inputComponent`, so the label,
 * helper text, `aria-invalid` and `aria-describedby` work as for any field:
 *
 *   <TextField multiline slotProps={{
 *     input: { inputComponent: CodeInputUI },
 *     htmlInput: { language: "graphql", minRows: 6 },
 *   }} />
 *
 * A highlighted `<pre>` (`data-code-block`, so the theme colours its tokens
 * from `palette.code`) sizes the field; the real textarea sits over it with
 * transparent text, keeping the caret, selection, typing and paste. Its
 * layout and colours are the theme's `[data-code-input]` rules. Pure UI.
 */

import React, { useMemo } from "react";

import {
  highlightToHtml,
  type CodeInputLanguage,
} from "../utils/code-highlight.util";

export interface CodeInputUIProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  language: CodeInputLanguage;
  /** The field's height in lines before its content grows it. */
  minRows?: number;
  /** Passed by MUI's InputBase to a custom input; not a DOM attribute. */
  ownerState?: unknown;
}

export const CodeInputUI = React.forwardRef<
  HTMLTextAreaElement,
  CodeInputUIProps
>(function CodeInputUI(
  { language, minRows = 3, value = "", ownerState: _ownerState, ...rest },
  ref
) {
  const text = String(value);
  const html = useMemo(() => highlightToHtml(text, language), [text, language]);
  return (
    <div
      data-code-input
      style={{ "--code-input-min-rows": minRows } as React.CSSProperties}
    >
      {/* The trailing newline gives a final empty line its height. */}
      <pre data-code-block aria-hidden="true">
        <code dangerouslySetInnerHTML={{ __html: `${html}\n` }} />
      </pre>
      <textarea ref={ref} value={text} spellCheck={false} {...rest} />
    </div>
  );
});
