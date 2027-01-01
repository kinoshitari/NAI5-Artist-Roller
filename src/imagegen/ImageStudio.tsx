import { createContext, useContext, useState } from "react";
import type { HistoryEntry } from "../types";
import { upsertNoteEntry } from "../prompt-notebook";
import {
  imageSettingsKey, imageToolKey, loadImageSettings, validateGuidance,
  type ArtistPreset, type ImageSettings, type ImageToolMode,
} from "./protocol";

function readMode(): ImageToolMode {
  try {
    const mode = localStorage.getItem(imageToolKey);
    return mode === "auto" || mode === "on" ? mode : "off";
  } catch { return "off"; }
}

export function useStudioState(output: { artists: string; combined: string }, history: HistoryEntry[]) {
  const [settings, setSettings] = useState(loadImageSettings);
  const [mode, setMode] = useState(readMode);
  const favorites = history.filter(h => h.favorite).map(h => ({
      id: "favorite:" + h.id, name: "★ " + (h.note?.trim() || h.edit?.artists || h.artistText).slice(0, 42),
      text: h.edit?.artists ?? h.artistText,
    }));
  const sources: ArtistPreset[] = [
    { id: "artists", name: "当前画师串", text: output.artists },
    { id: "combined", name: "当前画师＋预设", text: output.combined },
    ...favorites,
  ];
  const choices = [...settings.presets, ...sources];
  function changeMode(next: ImageToolMode) {
    localStorage.setItem(imageToolKey, next);
    setMode(next);
  }
  function save(next: ImageSettings, nextMode: ImageToolMode) {
    if (next.provider === "novelai") validateGuidance(next.novelai);
    if (next.presets.some(p => !p.text.trim() || !p.name.trim()))
      throw new Error("请填写预设名称和画师串，或删除空预设。");
    const data = JSON.stringify(next);
    localStorage.setItem(imageSettingsKey, data);
    if (localStorage.getItem(imageSettingsKey) !== data) throw new Error("未能写入本机，请检查浏览器存储。");
    setSettings(next);
    if (mode !== nextMode) changeMode(nextMode);
  }
  function persistSettings(next: ImageSettings) {
    const data = JSON.stringify(next);
    localStorage.setItem(imageSettingsKey, data);
    if (localStorage.getItem(imageSettingsKey) !== data)
      throw new Error("未能写入本机，请检查浏览器存储。");
    setSettings(next);
  }
  function upsertArtistPreset(input: { id?: string; name: string; text: string; note?: string }) {
    const { list, entry } = upsertNoteEntry(
      settings.presets,
      input,
      "custom:",
      "画师串预设",
    );
    persistSettings({ ...settings, presets: list });
    return entry;
  }
  function removeArtistPreset(id: string) {
    const nextPresets = settings.presets.filter((p) => p.id !== id);
    const nextDefault = settings.artistPreset === id ? "" : settings.artistPreset;
    persistSettings({ ...settings, presets: nextPresets, artistPreset: nextDefault });
  }
  function setDefaultArtistPreset(id: string) {
    persistSettings({ ...settings, artistPreset: id });
  }
  return {
    settings,
    mode,
    choices,
    sources,
    favorites,
    savedPresets: [...settings.presets, ...favorites],
    changeMode,
    save,
    upsertArtistPreset,
    removeArtistPreset,
    setDefaultArtistPreset,
  };
}

export const ImageStudio = createContext<ReturnType<typeof useStudioState> | null>(null);
export const useStudio = () => useContext(ImageStudio)!;

export function PresetSelect({ choices, value, onChange, disabled, label = "预设画师串", empty = "不添加", manage }: {
  choices: ArtistPreset[]; value: string; onChange: (id: string) => void;
  disabled?: boolean; label?: string; empty?: string; manage?: boolean;
}) {
  const picked = choices.find(p => p.id === value);
  return <select aria-label={label} title={picked?.text || label} disabled={disabled}
    value={value} onChange={e => onChange(e.target.value)}>
    <option value="">{empty}</option>
    {value && !picked && <option value={value} disabled>预设已失效，请重新选择</option>}
    {choices.map(p => <option key={p.id} value={p.id} disabled={!p.text.trim() && !p.id.startsWith("custom:")}>{p.name || "未命名预设"}</option>)}
    {manage && <option value="new">管理画师串预设…</option>}
  </select>;
}
