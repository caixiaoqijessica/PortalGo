import { useEffect, useRef } from "react";

/**
 * Keyboard behaviour for a dialog: focus moves into it when it opens, Escape closes it, and focus goes
 * back to whatever opened it afterwards. Put the ref on the element with `role="dialog"` and give it
 * `tabIndex={-1}`.
 */
export function useDialog<T extends HTMLElement = HTMLDivElement>(open: boolean, onClose: () => void) {
  const dialogRef = useRef<T>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    // A field that focuses itself keeps the focus.
    if (dialog && !dialog.contains(opener)) dialog.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [open]);

  return dialogRef;
}
