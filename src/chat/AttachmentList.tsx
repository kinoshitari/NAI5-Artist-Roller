import { useEffect, useMemo, useState } from "react";
import { FileText, Image as ImageIcon, X } from "lucide-react";
import { ChatDialog } from "./ChatDialog";
import { dataUrl, readableSize } from "./attachments";
import { readAttachments } from "./attachment-store";
import type { AttachmentData, ChatAttachment } from "./types";

function AttachmentItem({
  file,
  body,
  onRemove,
}: {
  file: ChatAttachment;
  body?: AttachmentData;
  onRemove?: (id: string) => void;
}) {
  const [preview, setPreview] = useState(false);
  const [loaded, setLoaded] = useState<AttachmentData>();
  const [error, setError] = useState("");
  const item = body ?? loaded;
  useEffect(() => {
    if (item || (!preview && file.kind !== "image")) return;
    let active = true;
    readAttachments([file])
      .then(([r]) => {
        if (active) setLoaded(r);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [item, file, preview]);
  const thumbnail = useMemo(
    () => (file.kind === "image" && item ? dataUrl(item) : undefined),
    [item, file.kind],
  );
  const type =
    file.kind === "image" ? "图片" : file.kind === "pdf" ? "PDF" : "正文";
  return (
    <li className="chat-file">
      <button
        className="chat-file-open"
        type="button"
        aria-label={"查看附件 " + file.name}
        title={file.name}
        onClick={() => setPreview(true)}
      >
        {thumbnail ? (
          <img src={thumbnail} alt="" />
        ) : (
          <span className="chat-file-icon">
            {file.kind === "image" ? (
              <ImageIcon size={20} />
            ) : (
              <FileText size={20} />
            )}
          </span>
        )}
        <span className="chat-file-label">
          <b>{file.name}</b>
          <small>
            {type} · {readableSize(file.size)}
          </small>
        </span>
      </button>
      {onRemove && (
        <button
          className="icon-button chat-file-remove"
          aria-label={"移除附件 " + file.name}
          type="button"
          onClick={() => onRemove(file.id)}
        >
          <X size={15} />
        </button>
      )}
      {preview && (
        <ChatDialog title={file.name} onClose={() => setPreview(false)}>
          <div className="chat-file-preview">
            {error ? (
              <p role="alert">{error}</p>
            ) : !item ? (
              <p>正在读取附件…</p>
            ) : thumbnail ? (
              <img src={thumbnail} alt={file.name} />
            ) : file.kind === "text" ? (
              <pre>{item.data}</pre>
            ) : (
              <a href={dataUrl(item)} download={file.name}>
                下载 PDF · {readableSize(file.size)}
              </a>
            )}
          </div>
        </ChatDialog>
      )}
    </li>
  );
}

export function AttachmentList({
  files,
  bodies,
  onRemove,
}: {
  files: ChatAttachment[];
  bodies?: AttachmentData[];
  onRemove?: (id: string) => void;
}) {
  if (!files.length) return null;
  return (
    <ul className="chat-file-list" aria-label="附件">
      {files.map((file) => (
        <AttachmentItem
          key={file.id}
          file={file}
          body={bodies?.find((item) => item.file.id === file.id)}
          onRemove={onRemove}
        />
      ))}
    </ul>
  );
}
