export const AUTO_FORMAT_STORAGE_KEY = "nai5-prompt-auto-format-v1";

export function loadAutoFormatPreference(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_FORMAT_STORAGE_KEY);
    if (raw === "0" || raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function saveAutoFormatPreference(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_FORMAT_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage denial
  }
}

const CJK_SYMBOL_MAP: Record<string, string> = {
  "\u3000": " ",
  "，": ",",
  "、": ",",
  "。": ".",
  "；": ";",
  "：": ":",
  "（": "(",
  "）": ")",
  "【": "[",
  "】": "]",
  "［": "[",
  "］": "]",
  "「": "[",
  "」": "]",
  "『": "[",
  "』": "]",
  "〔": "[",
  "〕": "]",
  "｛": "{",
  "｝": "}",
  "！": "!",
  "？": "?",
  "～": "~",
  "－": "-",
  "—": "-",
  "–": "-",
  "＿": "_",
  "＋": "+",
  "＝": "=",
  "／": "/",
  "＼": "\\",
  "｜": "|",
  "“": '"',
  "”": '"',
  "‘": "'",
  "’": "'",
  "《": "<",
  "》": ">",
};

/**
 * 1:1 替换中文全角标点、全角字母数字及全角空格为英文半角字符。
 * 保持字符串长度完全不变，便于输入时无光标漂移实时转换。
 */
export function normalizeChinesePunctuation(text: string): string {
  if (!text) return text;
  let out = "";
  let changed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const mapped = CJK_SYMBOL_MAP[ch];
    if (mapped !== undefined) {
      out += mapped;
      changed = true;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
      changed = true;
      continue;
    }
    out += ch;
  }
  return changed ? out : text;
}

const WEIGHT_START_RE = /^[-+]?\d+(?:\.\d+)?::/;
const WEIGHT_BOUNDARY_RE = /^\s*,\s*[-+]?\d+(?:\.\d+)?::/;

function splitTopLevelTags(text: string): string[] {
  const parts: string[] = [];
  let buf = "";
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  let inNumeric = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (!inNumeric) {
      const m = WEIGHT_START_RE.exec(text.slice(i));
      if (m) {
        inNumeric = true;
        buf += m[0];
        i += m[0].length - 1;
        continue;
      }
    } else if (ch === ":" && text[i + 1] === ":") {
      inNumeric = false;
      buf += "::";
      i += 1;
      continue;
    }

    if (ch === "{") {
      braceDepth++;
      buf += ch;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      buf += ch;
      continue;
    }
    if (ch === "[") {
      bracketDepth++;
      buf += ch;
      continue;
    }
    if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      buf += ch;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      buf += ch;
      continue;
    }
    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      buf += ch;
      continue;
    }

    if ((ch === "," || ch === "\n" || ch === "\r") && !inNumeric && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0) {
      if (buf.trim()) parts.push(buf);
      buf = "";
      continue;
    }

    // If a numeric weight block forgot its closing `::` and hits a newline or another `, num::`, recover cleanly.
    if (inNumeric && (ch === "\n" || ch === "\r" || (ch === "," && WEIGHT_BOUNDARY_RE.test(text.slice(i))))) {
      inNumeric = false;
      if (buf.trim()) parts.push(buf);
      buf = "";
      continue;
    }

    buf += ch;
  }

  if (buf.trim()) parts.push(buf);
  return parts;
}

function cleanSingleTag(raw: string): string {
  let s = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Remove stray spaces right inside brackets and parens
  s = s.replace(/([{\[(])\s+/g, "$1");
  s = s.replace(/\s+([}\])])/g, "$1");
  // Remove spaces around NAI numerical weight delimiters `::`
  s = s.replace(/\s*::\s*/g, "::");
  // Remove spaces around tag prefix colon (`artist : foo` -> `artist:foo`) and SD numeric weights `(tag : 1.2)` -> `(tag:1.2)`
  s = s.replace(/\b(artist|year|character|copyright|general|meta|species)\s*:\s*/gi, "$1:");
  s = s.replace(/\s*:\s*(?=[-+]?\d+(?:\.\d+)?\s*\))/g, ":");
  // Normalize inner commas (e.g. inside `{a , b}` or `1.2::a , b::`)
  s = s.replace(/\s*,\s*/g, ", ");
  s = s.replace(/^(?:,\s*)+|(?:\s*,)+$/g, "").trim();
  return s;
}

function dedupeKey(tag: string): string {
  return tag
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/(-?\d+)\.0+::/g, "$1::")
    .replace(/(-?\d+\.\d*?[1-9])0+::/g, "$1::")
    .trim();
}

export interface FormatPromptResult {
  text: string;
  changed: boolean;
  removedDuplicates: number;
  convertedPunctuation: boolean;
  trimmedSpaces: boolean;
}

/**
 * 整理提示词 / 画师串：
 * 1. 中文全角标点与字符自动转为英文半角字符
 * 2. 清理首尾/连续/括号内/冒号旁等冗余空格与空逗号
 * 3. 清除重复串（忽略大小写与等价数值权重尾零，保留首次出现顺序）
 */
export function formatPromptText(raw: string): FormatPromptResult {
  if (!raw) {
    return {
      text: "",
      changed: false,
      removedDuplicates: 0,
      convertedPunctuation: false,
      trimmedSpaces: false,
    };
  }

  const normalized = normalizeChinesePunctuation(raw);
  const convertedPunctuation = normalized !== raw;

  const rawParts = splitTopLevelTags(normalized);
  const cleanedParts: string[] = [];
  const seen = new Set<string>();
  let removedDuplicates = 0;

  for (const part of rawParts) {
    const cleaned = cleanSingleTag(part);
    if (!cleaned) continue;
    const key = dedupeKey(cleaned);
    if (seen.has(key)) {
      removedDuplicates++;
      continue;
    }
    seen.add(key);
    cleanedParts.push(cleaned);
  }

  const formatted = cleanedParts.join(", ");
  const withoutDedupe = rawParts.map(cleanSingleTag).filter(Boolean).join(", ");
  const trimmedSpaces = withoutDedupe !== normalized;

  return {
    text: formatted,
    changed: formatted !== raw,
    removedDuplicates,
    convertedPunctuation,
    trimmedSpaces,
  };
}

export type PromptTokenKind =
  | "plain"
  | "brace"
  | "bracket"
  | "numeric";

export interface PromptToken {
  text: string;
  kind: PromptTokenKind;
  /** 嵌套深度（brace/bracket 1..4，其余为 0） */
  depth: number;
}

type Frame = "brace" | "bracket" | "numeric";

const SD_PAREN_WEIGHT_RE = /^\(([^()]+?)(:\s*[-+]?\d+(?:\.\d+)?)\)/;

/**
 * 检测从 pos 开始的连续 k 个相同开括号（{ 或 [）是否完整包裹到同一层级的连续 k 个闭括号。
 * 例如 `{{year 2026}}` 返回整段长度，使整段呈现统一的 2 级色块而非分层条纹；
 * 遇到 `{a, {{b}}}` 时外层只有 1 个 `{`，内层 `{{b}}` 单独命中 2 级，兼顾混合嵌套。
 */
function matchUniformWrap(
  text: string,
  pos: number,
  openCh: "{" | "[",
  closeCh: "}" | "]",
): { count: number; end: number } | null {
  let count = 0;
  while (text[pos + count] === openCh) count++;
  if (count === 0) return null;

  let depth = count;
  let minInnerDepth = count;
  let hasOtherWeight = false;

  for (let i = pos + count; i < text.length; i++) {
    const ch = text[i];
    if (ch === openCh) {
      depth++;
      continue;
    }
    if (ch === closeCh) {
      depth--;
      if (depth === 0) {
        let closeRun = 0;
        for (let j = i; j >= pos + count && text[j] === closeCh; j--) closeRun++;
        if (closeRun >= count && minInnerDepth >= count && !hasOtherWeight) {
          return { count, end: i + 1 };
        }
        return null;
      }
      if (depth < minInnerDepth) {
        let restAllClose = true;
        for (let k = i; k < i + depth; k++) {
          if (text[k + 1] !== closeCh) {
            restAllClose = false;
            break;
          }
        }
        if (!restAllClose) minInnerDepth = depth;
      }
      continue;
    }
    if ((openCh === "{" && (ch === "[" || ch === "]")) || (openCh === "[" && (ch === "{" || ch === "}"))) {
      hasOtherWeight = true;
    } else if (WEIGHT_START_RE.test(text.slice(i))) {
      hasOtherWeight = true;
    }
  }
  return null;
}

/**
 * 词法扫描器（无损：所有 token.text 拼接严格等于原文）：
 * - 大括号 `{...}` 加权（红色，depth 1..4 逐层加深）
 * - 中括号 `[...]` 减权（蓝色，depth 1..4 逐层加深）
 * - 数值权重 `1.2::...::` / `-0.8::...::` / `(tag:1.2)`（黄色，整段统一底色）
 */
export function tokenizePromptHighlight(text: string): PromptToken[] {
  if (!text) return [];
  const tokens: PromptToken[] = [];
  const stack: Frame[] = [];

  const pushToken = (chunk: string, kind: PromptTokenKind, depth = 0) => {
    if (!chunk) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind && prev.depth === depth) {
      prev.text += chunk;
    } else {
      tokens.push({ text: chunk, kind, depth });
    }
  };

  const countKind = (kind: "brace" | "bracket") => {
    let n = 0;
    for (const f of stack) if (f === kind) n++;
    return Math.min(4, n);
  };

  const activeStyle = (): { kind: PromptTokenKind; depth: number } => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const top = stack[i];
      if (top === "brace") return { kind: "brace", depth: countKind("brace") };
      if (top === "bracket") return { kind: "bracket", depth: countKind("bracket") };
      if (top === "numeric") return { kind: "numeric", depth: 0 };
    }
    return { kind: "plain", depth: 0 };
  };

  const popLast = (kind: Frame) => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i] === kind) {
        stack.splice(i, 1);
        return true;
      }
    }
    return false;
  };

  const hasNumeric = () => stack.includes("numeric");

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    // 1. NAI numerical weight opening: `1.2::` or `-0.8::`
    if (!hasNumeric()) {
      const m = WEIGHT_START_RE.exec(text.slice(i));
      if (m) {
        stack.push("numeric");
        pushToken(m[0], "numeric", 0);
        i += m[0].length - 1;
        continue;
      }
    } else if (ch === ":" && text[i + 1] === ":") {
      // Closing `::`
      popLast("numeric");
      pushToken("::", "numeric", 0);
      i += 1;
      continue;
    } else if (ch === "\n" || (ch === "," && WEIGHT_BOUNDARY_RE.test(text.slice(i)))) {
      // Guard unclosed numeric block at newline or next `, num::`
      popLast("numeric");
      const style = activeStyle();
      pushToken(ch, style.kind, style.depth);
      continue;
    }

    // 2. SD/WebUI numeric weight `(tag:1.2)` (leaves normal parens like `stone (ksorede)` untouched)
    if (ch === "(" && !hasNumeric()) {
      const m = SD_PAREN_WEIGHT_RE.exec(text.slice(i));
      if (m) {
        pushToken(m[0], "numeric", 0);
        i += m[0].length - 1;
        continue;
      }
    }

    // 3. Brace weighting `{ ... }` (Red, deeper per level)
    if (ch === "{") {
      const wrap = matchUniformWrap(text, i, "{", "}");
      if (wrap) {
        const totalDepth = Math.min(4, countKind("brace") + wrap.count);
        pushToken(text.slice(i, wrap.end), "brace", totalDepth);
        i = wrap.end - 1;
        continue;
      }
      stack.push("brace");
      pushToken("{", "brace", countKind("brace"));
      continue;
    }
    if (ch === "}") {
      const depth = countKind("brace");
      if (depth > 0) {
        pushToken("}", "brace", depth);
        popLast("brace");
      } else {
        const style = activeStyle();
        pushToken("}", style.kind, style.depth);
      }
      continue;
    }

    // 4. Bracket de-weighting `[ ... ]` (Blue, deeper per level)
    if (ch === "[") {
      const wrap = matchUniformWrap(text, i, "[", "]");
      if (wrap) {
        const totalDepth = Math.min(4, countKind("bracket") + wrap.count);
        pushToken(text.slice(i, wrap.end), "bracket", totalDepth);
        i = wrap.end - 1;
        continue;
      }
      stack.push("bracket");
      pushToken("[", "bracket", countKind("bracket"));
      continue;
    }
    if (ch === "]") {
      const depth = countKind("bracket");
      if (depth > 0) {
        pushToken("]", "bracket", depth);
        popLast("bracket");
      } else {
        const style = activeStyle();
        pushToken("]", style.kind, style.depth);
      }
      continue;
    }

    const style = activeStyle();
    pushToken(ch, style.kind, style.depth);
  }

  return tokens;
}
