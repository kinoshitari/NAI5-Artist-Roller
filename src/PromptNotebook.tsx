import { useMemo, useState } from "react";
import {
  ArrowDownToLine,
  BookMarked,
  Check,
  Copy,
  Pencil,
  Plus,
  Save,
  Search,
  Star,
  Trash2,
} from "lucide-react";
import { copyTextToClipboard } from "./browser-io";
import { ChatDialog } from "./chat/ChatDialog";
import type { ArtistPreset } from "./imagegen/protocol";
import { defaultNoteTitle, type PromptNoteEntry } from "./prompt-notebook";

export type NotebookTab = "artists" | "subject";

export function PromptNotebookDialog({
  initialTab,
  currentArtists,
  currentSubject,
  artistPresets,
  favoriteArtists,
  defaultArtistPresetId,
  subjectNotes,
  onSaveArtistPreset,
  onDeleteArtistPreset,
  onSetDefaultArtistPreset,
  onSaveSubjectNote,
  onDeleteSubjectNote,
  onApplyArtists,
  onAppendArtists,
  onApplySubject,
  onAppendSubject,
  onClose,
}: {
  initialTab: NotebookTab;
  currentArtists: string;
  currentSubject: string;
  artistPresets: ArtistPreset[];
  favoriteArtists: ArtistPreset[];
  defaultArtistPresetId: string;
  subjectNotes: PromptNoteEntry[];
  onSaveArtistPreset: (input: { id?: string; name: string; text: string; note?: string }) => void;
  onDeleteArtistPreset: (id: string) => void;
  onSetDefaultArtistPreset: (id: string) => void;
  onSaveSubjectNote: (input: { id?: string; name: string; text: string; note?: string }) => void;
  onDeleteSubjectNote: (id: string) => void;
  onApplyArtists: (text: string) => void;
  onAppendArtists: (text: string) => void;
  onApplySubject: (text: string) => void;
  onAppendSubject: (text: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<NotebookTab>(initialTab);
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftText, setDraftText] = useState(
    initialTab === "subject" ? currentSubject : currentArtists,
  );
  const [draftNote, setDraftNote] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  function switchTab(next: NotebookTab) {
    setTab(next);
    setQuery("");
    setEditingId(null);
    setDraftName("");
    setDraftNote("");
    setDraftText(next === "subject" ? currentSubject : currentArtists);
    setError("");
    setStatus("");
  }

  const entries: PromptNoteEntry[] = tab === "artists" ? artistPresets : subjectNotes;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.text.toLowerCase().includes(q) ||
        (item.note?.toLowerCase().includes(q) ?? false),
    );
  }, [entries, query]);

  function flash(msg: string) {
    setStatus(msg);
    setTimeout(() => {
      setStatus((cur) => (cur === msg ? "" : cur));
    }, 2600);
  }

  function handleSave() {
    const text = draftText.trim();
    if (!text) {
      setError("请先填写或填入需要保存的内容");
      return;
    }
    const fallback = tab === "artists" ? "画师串预设" : "主体提示词";
    const payload = {
      ...(editingId ? { id: editingId } : {}),
      name: draftName.trim() || defaultNoteTitle(text, fallback),
      text,
      note: draftNote.trim() || undefined,
    };
    try {
      if (tab === "artists") onSaveArtistPreset(payload);
      else onSaveSubjectNote(payload);
      setError("");
      flash(editingId ? "已更新笔记本条目" : "已保存到笔记本");
      setEditingId(null);
      setDraftName("");
      setDraftNote("");
      setDraftText(tab === "subject" ? currentSubject : currentArtists);
    } catch (e) {
      setError((e as Error).message || "保存失败");
    }
  }

  function startEdit(item: PromptNoteEntry) {
    setEditingId(item.id);
    setDraftName(item.name);
    setDraftText(item.text);
    setDraftNote(item.note ?? "");
    setError("");
  }

  function loadCurrentBox() {
    setEditingId(null);
    setDraftName("");
    setDraftNote("");
    setDraftText(tab === "subject" ? currentSubject : currentArtists);
    setError("");
  }

  return (
    <ChatDialog title="提示词与画师串笔记本" onClose={onClose}>
      <div className="notebook-modal">
        <div className="notebook-tabs" role="tablist" aria-label="笔记本分类">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "artists"}
            className={tab === "artists" ? "selected" : ""}
            onClick={() => switchTab("artists")}
          >
            <BookMarked size={15} />
            画师串笔记本 ({artistPresets.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "subject"}
            className={tab === "subject" ? "selected" : ""}
            onClick={() => switchTab("subject")}
          >
            <BookMarked size={15} />
            主体提示词笔记本 ({subjectNotes.length})
          </button>
        </div>

        <p className="notebook-desc">
          {tab === "artists"
            ? "已与生图设置中的「预设画师串」整合同步：在此保存或修改的条目，在调配台、生图设置和 AI 聊天中均可直接选用。"
            : "保存常用场景、角色、服装与打光主体提示词，随时一键导入或追加到「主体提示词」框中。"}
        </p>

        <section className="notebook-editor" aria-label={editingId ? "编辑条目" : "新建条目"}>
          <div className="notebook-editor-head">
            <strong>{editingId ? "正在编辑条目" : tab === "artists" ? "保存画师串预设" : "保存主体提示词"}</strong>
            <div className="notebook-editor-tools">
              <button type="button" className="text-button" onClick={loadCurrentBox}>
                填入当前框内容
              </button>
              {editingId && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setEditingId(null);
                    setDraftName("");
                    setDraftNote("");
                    setDraftText(tab === "subject" ? currentSubject : currentArtists);
                  }}
                >
                  取消编辑
                </button>
              )}
            </div>
          </div>
          <div className="notebook-editor-row">
            <input
              aria-label="条目名称"
              placeholder={tab === "artists" ? "预设名称（留空自动取开头）" : "提示词名称（留空自动取开头）"}
              maxLength={48}
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
            />
            <input
              aria-label="备注"
              placeholder="备注（可选，如画风/场景说明）"
              maxLength={80}
              value={draftNote}
              onChange={(e) => setDraftNote(e.target.value)}
            />
          </div>
          <textarea
            aria-label="条目内容"
            rows={3}
            placeholder={tab === "artists" ? "画师串内容…" : "主体提示词内容…"}
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            spellCheck={false}
          />
          <div className="notebook-editor-actions">
            <button type="button" className="image-primary" onClick={handleSave}>
              <Save size={14} />
              {editingId ? "保存修改" : "保存到笔记本"}
            </button>
            {error && <span className="notebook-error" role="alert">{error}</span>}
            {!error && status && <span className="notebook-status" role="status">{status}</span>}
          </div>
        </section>

        <div className="notebook-search">
          <Search size={15} aria-hidden />
          <input
            aria-label="搜索笔记本"
            placeholder="搜索名称、内容或备注…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="notebook-list">
          {filtered.length === 0 ? (
            <p className="notebook-empty">
              {entries.length === 0
                ? tab === "artists"
                  ? "画师串笔记本暂无条目。可以直接在上方保存当前画师串。"
                  : "主体提示词笔记本暂无条目。可以直接在上方保存当前主体提示词。"
                : "没有匹配的条目。"}
            </p>
          ) : (
            filtered.map((item) => {
              const isDefault = tab === "artists" && defaultArtistPresetId === item.id;
              return (
                <article className="notebook-card" key={item.id}>
                  <div className="notebook-card-head">
                    <strong>{item.name || "未命名"}</strong>
                    {isDefault && <span className="notebook-badge">生图默认</span>}
                    {item.note && <small className="notebook-note">{item.note}</small>}
                    <small className="notebook-len">{item.text.length} 字</small>
                  </div>
                  <p className="notebook-card-text">{item.text}</p>
                  <div className="notebook-card-actions">
                    <button
                      type="button"
                      className="image-primary"
                      onClick={() => {
                        if (tab === "artists") onApplyArtists(item.text);
                        else onApplySubject(item.text);
                        onClose();
                      }}
                    >
                      <ArrowDownToLine size={14} />
                      一键导入
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (tab === "artists") onAppendArtists(item.text);
                        else onAppendSubject(item.text);
                        flash("已追加到输入框");
                      }}
                    >
                      <Plus size={14} />
                      追加
                    </button>
                    {tab === "artists" && (
                      <button
                        type="button"
                        aria-pressed={isDefault}
                        title={isDefault ? "取消聊天/测试生图默认画师串" : "设为聊天与测试生图默认画师串"}
                        onClick={() => {
                          onSetDefaultArtistPreset(isDefault ? "" : item.id);
                          flash(isDefault ? "已取消生图默认画师串" : `已设为生图默认：${item.name}`);
                        }}
                      >
                        <Star size={14} />
                        {isDefault ? "默认" : "设为默认"}
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`编辑 ${item.name}`}
                      onClick={() => startEdit(item)}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label={`复制 ${item.name}`}
                      onClick={async () => {
                        if (await copyTextToClipboard(item.text)) {
                          setCopiedId(item.id);
                          setTimeout(() => setCopiedId((cur) => (cur === item.id ? null : cur)), 1800);
                        }
                      }}
                    >
                      {copiedId === item.id ? <Check size={14} /> : <Copy size={14} />}
                    </button>
                    <button
                      type="button"
                      aria-label={`删除 ${item.name}`}
                      onClick={() => {
                        if (tab === "artists") onDeleteArtistPreset(item.id);
                        else onDeleteSubjectNote(item.id);
                        if (editingId === item.id) setEditingId(null);
                        flash("已删除条目");
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </article>
              );
            })
          )}
        </div>

        {tab === "artists" && favoriteArtists.length > 0 && (
          <details className="notebook-favorites">
            <summary>历史收藏画师串（{favoriteArtists.length}）</summary>
            <div className="notebook-fav-list">
              {favoriteArtists.map((fav) => (
                <div key={fav.id} className="notebook-fav-row">
                  <span title={fav.text}>{fav.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyArtists(fav.text);
                      onClose();
                    }}
                  >
                    导入
                  </button>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </ChatDialog>
  );
}
