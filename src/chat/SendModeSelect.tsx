import type { SendMode } from "./types";

const choices: Record<SendMode, { name: string; hint: string }> = {
  standard: { name: "标准发送", hint: "按上下文设置发送历史，需要看原图细节时用这一档。" },
  scaled: { name: "适屏看图", hint: "较大的图片改发适屏预览，原图保存在本机；适合看整体构图和色彩。" },
  followup: { name: "轻量追问", hint: "旧附件只带文件名，较早的助手回复取首尾。保留系统提示、本轮原文和本轮附件。" },
};
export const sendModeHint = (mode: SendMode) => choices[mode].hint;
export const shortSendMode = (mode: SendMode) => choices[mode].name.slice(0, 2);
export function SendModeSelect({ value, onChange, disabled }: {
  value: SendMode; onChange: (mode: SendMode) => void; disabled?: boolean;
}) {
  return <select aria-label="本会话发送方式" title={sendModeHint(value)}
    value={value} onChange={(e) => onChange(e.target.value as SendMode)} disabled={disabled}>
    {(Object.entries(choices) as [SendMode, typeof choices.standard][]).map(([id, item]) =>
      <option key={id} value={id}>{item.name}</option>)}
  </select>;
}
