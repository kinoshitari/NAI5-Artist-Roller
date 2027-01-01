import { uid } from "./chat/types";

export const SUBJECT_NOTEBOOK_KEY = "nai5-subject-notebook-v1";

export interface PromptNoteEntry {
  id: string;
  name: string;
  text: string;
  note?: string;
  updatedAt?: number;
}

export function defaultNoteTitle(text: string, fallback: string): string {
  const first = text
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 22);
  return first || fallback;
}

export function loadSubjectNotebook(): PromptNoteEntry[] {
  try {
    const raw = localStorage.getItem(SUBJECT_NOTEBOOK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PromptNoteEntry =>
          !!item &&
          typeof item === "object" &&
          typeof item.id === "string" &&
          typeof item.name === "string" &&
          typeof item.text === "string",
      )
      .map((item) => ({
        id: item.id,
        name: item.name,
        text: item.text,
        ...(typeof item.note === "string" && item.note ? { note: item.note } : {}),
        ...(typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)
          ? { updatedAt: item.updatedAt }
          : {}),
      }));
  } catch {
    return [];
  }
}

export function saveSubjectNotebook(entries: PromptNoteEntry[]): void {
  const data = JSON.stringify(entries);
  localStorage.setItem(SUBJECT_NOTEBOOK_KEY, data);
  if (localStorage.getItem(SUBJECT_NOTEBOOK_KEY) !== data) {
    throw new Error("未能保存主体提示词笔记本，请检查浏览器存储空间。");
  }
}

export function upsertNoteEntry(
  entries: PromptNoteEntry[],
  input: { id?: string; name: string; text: string; note?: string },
  prefix: string,
  fallbackTitle: string,
): { list: PromptNoteEntry[]; entry: PromptNoteEntry } {
  const text = input.text.trim();
  if (!text) throw new Error("内容不能为空");
  const name = input.name.trim() || defaultNoteTitle(text, fallbackTitle);
  const note = input.note?.trim() || undefined;
  const now = Date.now();
  if (input.id) {
    const existing = entries.find((e) => e.id === input.id);
    if (existing) {
      const updated: PromptNoteEntry = {
        id: existing.id,
        name,
        text,
        ...(note ? { note } : {}),
        updatedAt: now,
      };
      return {
        list: entries.map((e) => (e.id === existing.id ? updated : e)),
        entry: updated,
      };
    }
  }
  const entry: PromptNoteEntry = {
    id: prefix + uid(),
    name,
    text,
    ...(note ? { note } : {}),
    updatedAt: now,
  };
  return { list: [entry, ...entries], entry };
}

export function appendPromptText(current: string, addition: string): string {
  const base = current.trim().replace(/[,\s，]+$/, "");
  const next = addition.trim().replace(/^[,\s，]+/, "");
  if (!base) return next;
  if (!next) return current;
  return `${base}, ${next}`;
}
