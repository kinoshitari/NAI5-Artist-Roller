import { useState } from "react";
import type { AppState, PromptEdit } from "./types";

export type PromptTab = keyof PromptEdit | "subject";
type Source = PromptEdit & { seed?: string };
type Timeline<T> = { past: T[]; value: T; future: T[]; typing?: string; time?: number };

const start = <T>(value: T): Timeline<T> => ({ past: [], value, future: [] });
export function pushEdit<T>(line: Timeline<T>, value: T, typing?: string, time = 0): Timeline<T> {
  const group = typing && line.typing === typing && time - (line.time ?? 0) < 750;
  return { past: group ? line.past : [...line.past.slice(-79), line.value], value, future: [], typing, time };
}
export function moveEdit<T>(line: Timeline<T>, redo: boolean): Timeline<T> {
  const { past, future, value } = line;
  if (redo) return future.length
    ? { past: [...past, value], value: future[0], future: future.slice(1) } : line;
  return past.length
    ? { past: past.slice(0, -1), value: past[past.length - 1], future: [value, ...future] } : line;
}
const same = (a: PromptEdit, b: PromptEdit) => a.artists === b.artists && a.combined === b.combined;
const plain = ({ artists, combined }: PromptEdit): PromptEdit => ({ artists, combined });

// An editable draft is text, not a new set of sampled rows. Keep the computed result intact.
export function replaceArtists(base: PromptEdit, current: PromptEdit, artists: string): PromptEdit {
  const linked = current.artists && current.combined.startsWith(current.artists) ? current : base;
  const suffix = linked.combined.slice(linked.artists.length).replace(/^,\s*/, "");
  return { artists, combined: [artists, suffix].filter(Boolean).join(", ") };
}

export function usePromptEditor(source: Source, initial: AppState, tab: PromptTab, valid: boolean) {
  const [base, setBase] = useState(source);
  const [pair, setPair] = useState(() => start(initial.edit ?? plain(source)));
  const [subject, setSubject] = useState(() => start(initial.subject ?? ""));
  if (valid && (!same(base, source) || base.seed !== source.seed)) {
    // A preset/year change keeps a hand-written artist list. A new draw starts from its own rows.
    const next = base.seed === source.seed && base.artists === source.artists && pair.value.artists !== base.artists
      ? replaceArtists(source, source, pair.value.artists) : plain(source);
    setBase(source);
    if (!same(next, pair.value)) setPair(pushEdit(pair, next));
  }
  const isSubject = tab === "subject";
  const line = isSubject ? subject : pair;
  function change(value: string, typing = false, field = tab) {
    const key = typing ? field : undefined, now = Date.now();
    if (field === "subject") setSubject(v => pushEdit(v, value, key, now));
    else setPair(v => pushEdit(v, field === "artists" ? replaceArtists(base, v.value, value)
      : { ...v.value, combined: value }, key, now));
  }
  function move(redo: boolean) {
    if (isSubject) setSubject(v => moveEdit(v, redo));
    else setPair(v => moveEdit(v, redo));
  }
  function restore(next: Source, edit?: PromptEdit, restoredSubject?: string) {
    setBase(next);
    const value = edit ?? plain(next);
    if (restoredSubject !== undefined) {
      setSubject(start(restoredSubject));
      setPair(start(value));
    } else if (!same(pair.value, value)) setPair(pushEdit(pair, value));
  }
  return {
    value: isSubject ? subject.value : pair.value[tab],
    edit: same(pair.value, base) ? undefined : pair.value,
    subject: subject.value, canUndo: !!line.past.length, canRedo: !!line.future.length,
    change, move, restore,
    reset: () => setPair(v => pushEdit(v, plain(base))),
  };
}
