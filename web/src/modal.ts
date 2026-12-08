import { useEffect } from "react";

const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

/**
 * What a modal dialog does: while it is open the page behind is inert and focus starts on `start`, Tab stays inside and Esc
 * calls `onClose`; when it goes, the page is given back and focus returns to where it was, or to what `returnTo` finds when
 * that element has left the page. The dialog must be rendered as a direct child of the app's root, so its siblings are
 * everything behind it. Returns the dialog's key handler.
 */
export function useModal(root: React.RefObject<HTMLElement | null>, start: React.RefObject<HTMLElement | null>, onClose: () => void, returnTo?: () => HTMLElement | null) {
  useEffect(() => {
    const dialog = root.current;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const behind = [...(dialog?.parentElement?.children ?? [])].filter((el) => el !== dialog && !el.hasAttribute("inert"));
    for (const el of behind) el.setAttribute("inert", "");
    start.current?.focus();
    return () => {
      for (const el of behind) el.removeAttribute("inert");
      if (before?.isConnected) before.focus();
      else returnTo?.()?.focus();
    };
  }, []);

  return (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      onClose();
    } else if (e.key === "Tab") {
      const items = [...(root.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
}
