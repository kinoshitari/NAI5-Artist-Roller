import { describe, expect, it } from "vitest";
import {
  formatPromptText,
  normalizeChinesePunctuation,
  tokenizePromptHighlight,
} from "../src/prompt-format";

describe("normalizeChinesePunctuation", () => {
  it("将中文全角标点、全角字母数字与全角空格 1:1 转为英文字符", () => {
    expect(normalizeChinesePunctuation("１ｇｉｒｌ，｛ｂｌｕｅ　ｅｙｅｓ｝、【ｂｌｕｒｒｙ】、（ｔａｇ：１。２）")).toBe(
      "1girl,{blue eyes},[blurry],(tag:1.2)",
    );
    expect(normalizeChinesePunctuation("1。05：：artist：alp：：")).toBe("1.05::artist:alp::");
  });

  it("保持原样长度不变，不破坏中文正文字符", () => {
    const src = "月与海，单色极简插画";
    const out = normalizeChinesePunctuation(src);
    expect(out).toBe("月与海,单色极简插画");
    expect(out.length).toBe(src.length);
  });
});

describe("formatPromptText", () => {
  it("自动转换中文符号、清理多余空格并按首次顺序去重", () => {
    const raw =
      "  1girl ， {  blue eyes  } ，  1girl  ， [  blurry  ] ， 1.20 ：： artist : foo ：： ， 1.2::artist:foo:: ， , ";
    const res = formatPromptText(raw);
    expect(res.text).toBe("1girl, {blue eyes}, [blurry], 1.20::artist:foo::");
    expect(res.removedDuplicates).toBe(2);
    expect(res.convertedPunctuation).toBe(true);
    expect(res.trimmedSpaces).toBe(true);
    expect(res.changed).toBe(true);
  });

  it("保留英文词组内单个空格及数值权重块内的逗号结构", () => {
    const raw = "1.05::artist:stone (ksorede), artist:alp ::,  long   hair , Best Quality, best quality";
    const res = formatPromptText(raw);
    expect(res.text).toBe("1.05::artist:stone (ksorede), artist:alp::, long hair, Best Quality");
    expect(res.removedDuplicates).toBe(1);
  });

  it("无多余字符与重复时不改动文本", () => {
    const clean = "studio ink, blue eyes";
    const res = formatPromptText(clean);
    expect(res.text).toBe(clean);
    expect(res.changed).toBe(false);
    expect(res.removedDuplicates).toBe(0);
  });
});

describe("tokenizePromptHighlight", () => {
  it("无损切分并正确标注大括号红、中括号蓝（逐层递增）与数值权重黄", () => {
    const sample =
      "1.05::artist:stone (ksorede) ::, {glow}, {{bright}}, {{{vivid}}}, {{{{max}}}}, [fog], [[dim]], [[[dark]]], [[[[deep]]]], (moon:1.3), plain";
    const tokens = tokenizePromptHighlight(sample);
    expect(tokens.map((t) => t.text).join("")).toBe(sample);

    expect(tokens.some((t) => t.kind === "numeric" && t.text === "1.05::artist:stone (ksorede) ::")).toBe(true);
    expect(tokens.some((t) => t.kind === "brace" && t.depth === 1 && t.text === "{glow}")).toBe(true);
    expect(tokens.some((t) => t.kind === "brace" && t.depth === 2 && t.text === "{{bright}}")).toBe(true);
    expect(tokens.some((t) => t.kind === "brace" && t.depth === 3 && t.text === "{{{vivid}}}")).toBe(true);
    expect(tokens.some((t) => t.kind === "brace" && t.depth === 4 && t.text === "{{{{max}}}}")).toBe(true);

    expect(tokens.some((t) => t.kind === "bracket" && t.depth === 1 && t.text === "[fog]")).toBe(true);
    expect(tokens.some((t) => t.kind === "bracket" && t.depth === 2 && t.text === "[[dim]]")).toBe(true);
    expect(tokens.some((t) => t.kind === "bracket" && t.depth === 3 && t.text === "[[[dark]]]")).toBe(true);
    expect(tokens.some((t) => t.kind === "bracket" && t.depth === 4 && t.text === "[[[[deep]]]]")).toBe(true);

    expect(tokens.some((t) => t.kind === "numeric" && t.text === "(moon:1.3)")).toBe(true);
    expect(tokens.some((t) => t.kind === "plain" && t.text.includes("plain"))).toBe(true);
  });

  it("未闭合数值权重不会把后续整行染黄，普通括号保留原色", () => {
    const sample = "1.2::unclosed, 0.8::ok::, whale (girl)";
    const tokens = tokenizePromptHighlight(sample);
    expect(tokens.map((t) => t.text).join("")).toBe(sample);
    const tail = tokens[tokens.length - 1];
    expect(tail.kind).toBe("plain");
    expect(tail.text).toContain("whale (girl)");
  });
});
