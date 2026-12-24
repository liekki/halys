// Bottom sheet: closes on a tap outside, Escape, or dragging the handle down. A modal <dialog>, so the browser keeps
// the focus off the page behind it, and gives it back to what opened the sheet.
import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const startY = useRef<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // The sheet itself, not its first button: that may be at the very end.
    body.current!.focus({ preventScroll: true });
    return () => el.close(); // while still in the page: only then does the focus go back
  }, []);
  return (
    <dialog
      ref={dialog}
      className="sheet-backdrop"
      aria-label={title}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // Closed by the browser alone. The event comes late: by then the sheet may be gone, or open again.
      onClose={() => dialog.current && !dialog.current.open && onClose()}
    >
      <div ref={body} className="sheet" tabIndex={-1}>
        <div
          className="sheet-handle"
          onPointerDown={(e) => {
            startY.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (startY.current === null || !body.current) return;
            body.current.style.transform = `translateY(${Math.max(0, e.clientY - startY.current)}px)`;
          }}
          onPointerUp={(e) => {
            const dy = startY.current === null ? 0 : e.clientY - startY.current;
            startY.current = null;
            if (body.current) body.current.style.transform = '';
            if (dy > 60) onClose();
          }}
        >
          <i />
        </div>
        <h3 className="sheet-title">{title}</h3>
        {children}
      </div>
    </dialog>
  );
}
