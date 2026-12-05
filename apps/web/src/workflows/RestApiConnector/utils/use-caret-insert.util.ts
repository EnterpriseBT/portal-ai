/**
 * Insert into a controlled text field at its caret, then put the caret
 * after the insertion (#1164). Until the field has had focus its caret
 * means nothing, so an insertion appends. Local UI state only: the field's
 * value and onChange stay the caller's.
 *
 * The insertion goes through the browser's editing path (#1220,
 * `replaceText`), so Ctrl/Cmd+Z undoes it; where the browser refuses, it
 * falls back to onChange.
 */

import { useLayoutEffect, useRef } from "react";

import { replaceText } from "../../../utils/replace-text.util";

type Insert = (
  text: string,
  start: number,
  end: number,
  token: string
) => { text: string; caret: number };

export function useCaretInsert(
  value: string,
  onChange: (value: string) => void,
  insert: Insert
) {
  const inputRef = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);
  const hadFocus = useRef(false);
  const pendingCaret = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (pendingCaret.current === null || !el) return;
    el.focus();
    el.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [value]);

  const insertToken = (token: string) => {
    const el = inputRef.current;
    const focused = el !== null && hadFocus.current;
    const start = focused ? (el.selectionStart ?? value.length) : value.length;
    const end = focused ? (el.selectionEnd ?? value.length) : value.length;
    const next = insert(value, start, end, token);
    if (next.text === value) {
      // Nothing changes, so no re-render would place the caret: place it
      // now, rather than leave a caret move for the next keystroke.
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
      return;
    }
    pendingCaret.current = next.caret;
    // The insert replaces [start, end) and keeps the text either side.
    const tail = value.length - end;
    const keepsEnds =
      next.text.startsWith(value.slice(0, start)) &&
      next.text.endsWith(value.slice(end)) &&
      next.text.length - tail >= start;
    const inserted = next.text.slice(start, next.text.length - tail);
    if (el && keepsEnds && replaceText(el, start, end, inserted)) return;
    onChange(next.text);
  };

  const onFocus = () => {
    hadFocus.current = true;
  };

  return { inputRef, onFocus, insertToken };
}
