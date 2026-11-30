import { describe, expect, it } from "vitest";
import { prepareAttachment } from "../src/chat/attachments";
import {
  activeModel,
  addModels,
  configureModel,
  removeActiveModel,
  selectModel,
} from "../src/chat/model-library";
import { buildChatRequest, newProvider } from "../src/chat/providers";
import {
  initialChat,
  exportChat,
  importChat,
  readChatBackup,
} from "../src/chat/storage";
import { append, editAndResend, fork, pathTo } from "../src/chat/tree";
import type { AttachmentData, Protocol } from "../src/chat/types";

const image: AttachmentData = {
  file: {
    id: "picture",
    name: "调色板.png",
    kind: "image",
    mime: "image/png",
    size: 8,
  },
  data: "iVBORw0KGgo=",
};
const pdf: AttachmentData = {
  file: {
    id: "document",
    name: "design.pdf",
    kind: "pdf",
    mime: "application/pdf",
    size: 8,
  },
  data: "JVBERi0xLjQ=",
};
const note: AttachmentData = {
  file: {
    id: "note",
    name: "notes.md",
    kind: "text",
    mime: "text/plain",
    size: 7,
  },
  data: "# Notes",
};
const turn = {
  role: "user" as const,
  content: "看看这两份附件",
  attachments: [note, image, pdf],
};
const formats = ["openai", "openai-responses", "anthropic", "gemini"] as const;
function setup(protocol: Protocol, vision: boolean) {
  const provider = { ...newProvider(protocol), model: "text" };
  return configureModel(selectModel(addModels(provider, ["eye"]), "eye"), {
    vision,
  });
}

describe("供应商的模型列表", () => {
  it("保留旧模型、旧思考深度和手填 ID，刷新目录保留逐模型开关", () => {
    const old = {
      ...newProvider(),
      model: "relay/original",
      reasoningEffort: "high" as const,
    };
    const added = addModels(old, [
      " vision ",
      "text",
      "vision",
      old.model,
      " ",
    ]);
    expect(added.models!.map((m) => m.id)).toEqual([
      "relay/original",
      "vision",
      "text",
    ]);
    expect(added.model).toBe(old.model);
    const vision = configureModel(selectModel(added, "vision"), {
      vision: true,
      reasoningEffort: "ultra",
    });
    const refreshed = addModels(vision, ["text", "vision", "new"]);
    expect(activeModel(refreshed)).toEqual({
      id: "vision",
      vision: true,
      reasoningEffort: "ultra",
    });
    const original = selectModel(refreshed, old.model);
    expect(original.reasoningEffort).toBe("high");
    expect(activeModel(original)?.vision).toBe(false);
    expect(selectModel(original, "text").reasoningEffort).toBe("");
    expect(removeActiveModel(refreshed).model).toBe(old.model);
  });
});
describe("模型附件协议", () => {
  it.each(formats)("%s 传递正文、真实图片与 PDF 字节", (proto) => {
    const body: any = buildChatRequest(setup(proto, true), "", [turn]).body;
    const parts =
      proto === "gemini"
        ? body.contents[0].parts
        : (proto === "openai-responses" ? body.input : body.messages)[0]
            .content;
    expect(JSON.stringify(parts)).toContain(note.data);
    if (proto === "gemini") {
      expect(parts[1]).toEqual({
        inlineData: { mimeType: "image/png", data: image.data },
      });
      expect(parts[2]).toEqual({
        inlineData: { mimeType: "application/pdf", data: pdf.data },
      });
    } else if (proto === "anthropic") {
      expect(parts[1]).toMatchObject({
        type: "image",
        source: { type: "base64", media_type: "image/png", data: image.data },
      });
      expect(parts[2]).toMatchObject({
        type: "document",
        source: { media_type: "application/pdf", data: pdf.data },
      });
    } else if (proto === "openai-responses") {
      expect(parts[1]).toEqual({
        type: "input_image",
        image_url: "data:image/png;base64," + image.data,
      });
      expect(parts[2]).toEqual({
        type: "input_file",
        filename: pdf.file.name,
        file_data: "data:application/pdf;base64," + pdf.data,
      });
    } else {
      expect(parts[1]).toEqual({
        type: "image_url",
        image_url: { url: "data:image/png;base64," + image.data },
      });
      expect(parts[2]).toEqual({
        type: "file",
        file: {
          filename: pdf.file.name,
          file_data: "data:application/pdf;base64," + pdf.data,
        },
      });
    }
  });
  it.each(formats)(
    "%s 纯文本模型接收文件正文，并在发送视觉附件前报错",
    (proto) => {
      const p = setup(proto, false);
      expect(() => buildChatRequest(p, "", [turn])).toThrow(/视觉/);
      expect(
        JSON.stringify(
          buildChatRequest(p, "", [
            { ...turn, content: "", attachments: [note] },
          ]).body,
        ),
      ).toContain(note.data);
    },
  );
});
describe("附件与会话的生命周期", () => {
  it("允许文本文件，拒绝伪装为正文的二进制和空文件", async () => {
    expect(
      (await prepareAttachment(new File(["你好！"], "笔记.md"))).data,
    ).toBe("你好！");
    await expect(
      prepareAttachment(new File(["a\0b"], "a.txt")),
    ).rejects.toThrow(/文本/);
    await expect(prepareAttachment(new File([], "empty.png"))).rejects.toThrow(
      /非空/,
    );
  });
  it("分支和编辑共用附件，备份携带正文并验证字节，导入不覆盖设备上的原文件", () => {
    const s = initialChat();
    s.providers[0] = setup("openai-responses", true);
    s.providerId = s.providers[0].id;
    const first = append(s.sessions[0], "user", "", {
      attachments: [image.file, note.file],
    });
    s.sessions[0] = editAndResend(
      fork(first, first.activeLeafId, "副线"),
      first.activeLeafId!,
      "再看",
      "fork",
    );
    expect(pathTo(s.sessions[0]).at(-1)?.attachments).toEqual([
      image.file,
      note.file,
    ]);
    const raw = exportChat(s, true, [image, note]);
    const copy = readChatBackup(raw);
    expect(copy.files.map((a) => a.data)).toEqual([image.data, note.data]);
    expect(copy.state.providers[0].models).toEqual(s.providers[0].models);
    expect(pathTo(copy.state.sessions[0]).at(-1)?.attachments?.[0].id).toBe(
      copy.files[0].file.id,
    );
    expect(copy.files[0].file.id).not.toBe(image.file.id);
    const broken = JSON.parse(raw);
    broken.attachmentData.picture = "data:bad";
    expect(() => readChatBackup(JSON.stringify(broken))).toThrow(/损坏/);
    delete broken.attachmentData;
    expect(() => readChatBackup(JSON.stringify(broken))).toThrow(/缺少/);
    expect(importChat(JSON.stringify(initialChat())).version).toBe(1);
  });
});
