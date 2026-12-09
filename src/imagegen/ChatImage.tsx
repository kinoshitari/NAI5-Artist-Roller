import { useState } from "react";
import { ImageIcon } from "lucide-react";
import { ChatDialog } from "../chat/ChatDialog";
import { ImagePreview } from "./ImagePreview";
import { promptLimit, readImagePrompt, type ImagePrompt } from "./protocol";
import type { SavedImage } from "./store";
import { useImages } from "./use-images";

export interface ChatImages {
  scope: string; enabled: boolean; onAttach: (image: SavedImage) => void; openSettings: () => void;
  usePrompt: (text: string, scope: string, options?: Omit<ImagePrompt, "prompt">) => void;
}

export function ChatImageCard({ scope, text, controls }: { scope: string; text: string; controls: ChatImages }) {
  const job = useImages(scope);
  let input: ImagePrompt | undefined, error: string | undefined;
  try { input = readImagePrompt(text); }
  catch (e) { error = (e as Error).message; }
  return <section className="chat-image-card" aria-label="生图卡片">
    <header><ImageIcon size={18}/> <strong>生图请求</strong>
      <button onClick={controls.openSettings}>生图设置</button>
    </header>
    {error ? <p role="alert">{error}</p> : <p className="chat-image-prompt">{input?.prompt}</p>}
    {controls.enabled && <div className="generation-actions">
      <button className="image-primary" disabled={!input || !!job.pending} onClick={() => input && void job.run(input)}>一键生成</button>
      <button onClick={() => controls.usePrompt(input?.prompt ?? text, scope + ":edit", { size: input?.size, negative: input?.negative })}>编辑提示词再生成</button>
    </div>}
    {!controls.enabled && <small>开启输入栏的「生图工具」后可生成新图。</small>}
    <ImagePreview job={job} compact onAttach={controls.onAttach} openSettings={controls.openSettings}/>
  </section>;
}

export function PromptImageDialog({ initial, scope, options, close, onAttach }: {
  initial: string; scope: string; options?: Omit<ImagePrompt, "prompt">; close: () => void; onAttach: ChatImages["onAttach"];
}) {
  const [text, setText] = useState(initial);
  const job = useImages(scope);
  return <ChatDialog title="用此提示词生图" onClose={close}>
    <div className="image-prompt-dialog">
      <label>生图提示词<textarea aria-label="生图提示词" rows={5} maxLength={promptLimit} value={text} onChange={e => setText(e.target.value)}/></label>
      <div className="generation-actions"><button className="image-primary" disabled={!text.trim() || !!job.pending}
        onClick={() => void job.run({ ...options, prompt: text })}>生成图片</button></div>
      <ImagePreview compact job={job} onAttach={image => { onAttach(image); close(); }}/>
    </div>
  </ChatDialog>;
}
