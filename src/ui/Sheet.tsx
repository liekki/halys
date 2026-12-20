// Bottom sheet: closes on a tap outside, Escape, or dragging the handle down.
import { useEffect, useRef, type ReactNode } from 'react';

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const startY = useRef<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div ref={body} className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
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
    </div>
  );
}
