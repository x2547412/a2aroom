import { useEffect, useRef, type ReactNode } from 'react';
import { ChevronLeft, X } from 'lucide-react';

export function Modal({ title, subtitle, children, onClose, page = false, closeDisabled = false }: { title: string; subtitle?: string; page?: boolean; closeDisabled?: boolean; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className={page ? "modal-backdrop profile-page" : "modal-backdrop"} aria-label={title}
    onCancel={(event) => { event.stopPropagation(); event.preventDefault(); if (!closeDisabled) onClose(); }}
    onClick={(event) => { if (!closeDisabled && event.target === event.currentTarget) onClose(); }}>
    <section className="modal">
      <header className="modal-header">{page && <button type="button" className="icon-button" disabled={closeDisabled} aria-label="会話に戻る" onClick={onClose}><ChevronLeft size={23} /></button>}<div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{!page && <button className="icon-button" disabled={closeDisabled} aria-label="閉じる" onClick={onClose}><X size={19} /></button>}</header>
      {children}
    </section>
  </dialog>;
}
