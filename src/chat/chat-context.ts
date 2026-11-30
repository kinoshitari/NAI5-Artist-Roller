import { needsVision, visionHint } from "./attachments";
import { readAttachments } from "./attachment-store";
import { activeModel } from "./model-library";
import { contextWindow } from "./providers";
import { withSources } from "./search";
import type { ChatNode, Provider } from "./types";

export async function chatContext(provider: Provider, history: ChatNode[]) {
  const vision = activeModel(provider)?.vision;
  const turns = contextWindow(provider, history);
  return Promise.all(
    turns.map(async (node, index) => {
      const files = node.attachments ?? [];
      let content = withSources(node.text, node.sources);
      let included = files;
      if (!vision && needsVision(files)) {
        if (index === turns.length - 1) throw new Error(visionHint);
        included = files.filter((f) => f.kind === "text");
        const names = files.filter((f) => f.kind !== "text").map((f) => f.name);
        content += "\n[此模型仅可见历史附件名称：" + names.join("、") + "]";
      }
      return {
        role: node.role,
        content,
        attachments: await readAttachments(included),
      };
    }),
  );
}
