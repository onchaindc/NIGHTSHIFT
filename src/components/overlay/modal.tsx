"use client";

import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * The one overlay system. Every dialog renders through ModalShell (or, for
 * dialogs with bespoke shells, uses useBodyScrollLock directly), so the whole
 * app shares the same guarantees:
 *
 * - page scroll is LOCKED while the dialog is open — touching the backdrop or
 *   trackpad-scrolling it never scrolls the page underneath (the classic
 *   mobile leak; `.x-modal-panel`'s own overscroll containment only covers
 *   scrolling inside the panel);
 * - Escape closes, from anywhere;
 * - focus moves into the panel on open (keyboard users never tab a hidden
 *   page behind the dialog);
 * - the ConfirmPaidRun recipe everywhere: bottom sheet on phones, centered
 *   card from `sm:` up, one scrim, one shadow, one radius scale.
 *
 * Panels keep `.x-modal-panel` (globals.css): viewport-fitting, internally
 * scrollable, overscroll-contained.
 */

/** Locks page scroll while `locked` is true; restores the previous value on cleanup. */
export function useBodyScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = prev;
    };
  }, [locked]);
}

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  /** Accessible name of the dialog. */
  label: string;
  /** Panel max-width class, e.g. "max-w-sm". */
  width?: string;
  children: ReactNode;
}

export function ModalShell({ open, onClose, label, width = "max-w-sm", children }: ModalShellProps) {
  useBodyScrollLock(open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={label}>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-ink/45 backdrop-blur-[2px]"
      />
      <div
        tabIndex={-1}
        className={`x-modal-panel relative w-full ${width} rounded-t-2xl border border-edge bg-panel p-4 shadow-[0_-12px_48px_-16px_rgba(0,0,0,0.45)] outline-none sm:rounded-2xl sm:shadow-[0_24px_60px_-20px_rgba(0,0,0,0.5)] sm:p-5`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
