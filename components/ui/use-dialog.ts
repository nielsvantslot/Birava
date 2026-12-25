"use client";

import { useEffect, useRef, type RefObject } from "react";
import { FocusCycle } from "@/lib/a11y/FocusCycle";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal behavior shared by every dialog: focus moves in on open, Tab stays
 * inside, Escape closes, the page behind doesn't scroll, and focus returns to
 * where it was on close. Put the returned ref and `tabIndex={-1}` on the
 * dialog element, and only render the component while it is open.
 */
export function useDialog<T extends HTMLElement = HTMLDivElement>(
  onClose: () => void,
  /** Focused on open; the dialog element itself when omitted. */
  initialFocus?: RefObject<HTMLElement | null>
): RefObject<T | null> {
  const dialogRef = useRef<T>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    (initialFocus?.current ?? dialog).focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const target = FocusCycle.target(
        focusable.length,
        focusable.findIndex((el) => el === document.activeElement),
        e.shiftKey
      );
      if (target === null) return;
      e.preventDefault();
      focusable[target]!.focus();
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = overflow;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [initialFocus]);

  return dialogRef;
}
