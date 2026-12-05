/**
 * Replace part of a text field through the browser's own editing path
 * (#1220), so Ctrl/Cmd+Z undoes it like typing. Setting a controlled
 * field's value from React (onChange) works but drops the browser's undo
 * history, which a Format or an inserted placeholder shouldn't.
 *
 * `execCommand("insertText")` is deprecated but implemented by every
 * browser the app supports, and it fires the field's input event, so
 * React's onChange reports the new value as it does for typing. Where it
 * isn't (jsdom), this returns false and the caller sets the value itself.
 */
export function replaceText(
  el: HTMLTextAreaElement | HTMLInputElement,
  start: number,
  end: number,
  text: string
): boolean {
  if (typeof document.execCommand !== "function") return false;
  el.focus();
  el.setSelectionRange(start, end);
  try {
    return document.execCommand("insertText", false, text) === true;
  } catch {
    return false;
  }
}
