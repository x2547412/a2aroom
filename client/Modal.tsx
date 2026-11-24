import { useEffect, useRef, type RefObject, type ReactNode } from 'react';
import { ChevronLeft, X } from 'lucide-react';

export function Modal({ title, subtitle, children, onClose, initialFocus, page = false, closeDisabled = false }: { title: string; subtitle?: string; initialFocus?: RefObject<HTMLElement | null>; page?: boolean; closeDisabled?: boolean; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element?.showModal();
    const target = initialFocus?.current ?? panel.current;
    target?.focus({ preventScroll: true });
    return () => {
      element?.close();
      if (document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [initialFocus]);
  return <dialog ref={dialog} className={page ? "modal-backdrop profile-page" : "modal-backdrop"} aria-label={title}
    onCancel={(event) => { event.stopPropagation(); event.preventDefault(); if (!closeDisabled) onClose(); }}
    onClick={(event) => { if (!closeDisabled && event.target === event.currentTarget) onClose(); }}>
    <section ref={panel} className="modal" tabIndex={-1}>
      <header className="modal-header">{page && <button type="button" className="icon-button" disabled={closeDisabled} aria-label="会話に戻る" onClick={onClose}><ChevronLeft size={23} /></button>}<div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{!page && <button className="icon-button" disabled={closeDisabled} aria-label="閉じる" onClick={onClose}><X size={19} /></button>}</header>
      {children}
    </section>
  </dialog>;
}
