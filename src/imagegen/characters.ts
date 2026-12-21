export type CharacterPrompt = { prompt: string; negative?: string };
type Composition = { prompt: string; characters?: CharacterPrompt[]; negative?: string };

// Read just the captions. Never spread model-supplied settings into a provider request.
export function readComposition(obj: Record<string, unknown>): Composition {
  const field = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const params = field(obj.parameters);
  const caption = field(field(obj.v4_prompt ?? params.v4_prompt).caption);
  const negativeCaption = field(field(obj.v4_negative_prompt ?? params.v4_negative_prompt).caption);
  const nested = field(obj.prompt);
  const raw = obj.characters ?? obj.character_prompts ?? obj.characterPrompts ?? obj.char_captions
    ?? nested.characters ?? nested.char_captions ?? caption.char_captions ?? params.characterPrompts;
  const base = typeof obj.prompt === "string" ? obj.prompt
    : obj.base_prompt ?? obj.basePrompt ?? obj.base_caption ?? nested.base ?? nested.base_prompt
      ?? nested.base_caption ?? caption.base_caption ?? (Array.isArray(raw) ? obj.input : undefined);
  const negative = obj.negative ?? obj.negative_prompt ?? negativeCaption.base_caption;
  if (raw !== undefined && !Array.isArray(raw)) throw new Error("characters 需要按顺序列出每个角色的提示词。");
  const negatives = negativeCaption.char_captions;
  const characters = (raw ?? []).map((item: unknown, i: number) => {
    const c = field(item);
    const prompt = typeof item === "string" ? item : c.prompt ?? c.char_caption ?? c.description;
    const neg = c.negative ?? c.negative_prompt ?? c.uc ?? (Array.isArray(negatives) ? field(negatives[i]).char_caption : undefined);
    if (typeof prompt !== "string" || !prompt.trim() || (neg !== undefined && typeof neg !== "string"))
      throw new Error("请检查角色 " + (i + 1) + " 的提示词与负面提示词。");
    return { prompt: prompt.trim(), ...(neg?.trim() ? { negative: neg.trim() } : {}) };
  });
  const prompt = base == null && characters.length >= 2 ? characters.length + " characters" : base;
  if (typeof prompt !== "string" || !prompt.trim() || (negative !== undefined && typeof negative !== "string"))
    throw new Error("生图块需要 prompt，negative 须为文本。");
  return {
    prompt: prompt.trim(),
    ...(characters.length ? { characters } : {}),
    ...(negative !== undefined ? { negative } : {}),
  };
}

// Some assistants split one scene into labelled text blocks instead of producing JSON.
export function characterSections(text: string): Composition | undefined {
  const roles: CharacterPrompt[] = [];
  const base = { prompt:"" }, negative = { prompt:"" };
  let section: CharacterPrompt | undefined, fenced = false;
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim().replace(/^(?:#{1,6}\s+|[-+*]\s+)/, "").replace(/\*\*/g, "");
    if (/^(?:~{3,}|\x60{3,})/.test(value)) {
      fenced = !fenced;
      if (!fenced) section = undefined;
      continue;
    }
    const label = /^(主提示词|总提示词|基础提示词|全局提示词|场景提示词|正向提示词|base[ _-]?prompt|positive[ _-]?prompt|负面提示词|负向提示词|negative[ _-]?prompt|(?:角色|人物|character)\s*(?:提示词|prompt)?\s*#?(?:[0-9一二三四五六七八九十]+|[A-Z])(?:\s*提示词)?)(?:\s*[（(]([^）)]+)[）)])?(?:\s*[:：]\s*(.*)|\s*)$/i.exec(
      value.replace(/^【([^】]+)】\s*[:：]?/, "$1："));
    let content = value;
    if (label) {
      if (/^(角色|人物|character)/i.test(label[1])) {
        section = { prompt:"" };
        roles.push(section);
      } else section = /^(负|negative)/i.test(label[1]) ? negative : base;
      content = [section === roles.at(-1) && label[2]?.trim(), label[3]?.trim()].filter(Boolean).join(", ");
    } else if ((!value && section?.prompt) || /^#/.test(line.trim()) || /^[-*]{3,}$/.test(value)) {
      section = undefined;
    }
    if (!content || !section) continue;
    section.prompt += (section.prompt ? "\n" : "") + content;
  }
  if (roles.length < 2 || roles.some(c => !c.prompt)) return;
  return { prompt: base.prompt || roles.length + " characters", characters:roles,
    ...(negative.prompt ? {negative:negative.prompt} : {}) };
}
