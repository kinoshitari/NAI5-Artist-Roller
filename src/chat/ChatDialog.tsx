import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";

export function ChatDialog({
  title,
  onClose,
  children,
  small = false,
  drawer = false,
  className = "",
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  small?: boolean;
  drawer?: boolean;
  className?: string;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = el.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      className={
        "modal chat-dialog" +
        (small ? " chat-small" : "") +
        (drawer ? " chat-drawer" : "") +
        (className ? " " + className : "")
      }
      aria-label={title}
      ref={el}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === el.current) onClose();
      }}
    >
      <div className="chat-dialog-inner">
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="close" aria-label="关闭弹窗" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
