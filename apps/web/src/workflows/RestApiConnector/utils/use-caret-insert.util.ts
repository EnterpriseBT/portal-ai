/**
 * Insert into a controlled text field at its caret, then put the caret
 * after the insertion (#1164). Until the field has had focus its caret
 * means nothing, so an insertion appends. Local UI state only: the field's
 * value and onChange stay the caller's.
 */

import { useLayoutEffect, useRef } from "react";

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
    pendingCaret.current = next.caret;
    onChange(next.text);
  };

  const onFocus = () => {
    hadFocus.current = true;
  };

  return { inputRef, onFocus, insertToken };
}
