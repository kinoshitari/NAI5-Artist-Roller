import { needsVision, visionHint } from "./attachments";
import { readAttachments } from "./attachment-store";
import { activeModel } from "./model-library";
import { planContext } from "./context-policy";
import type { PlannedTurn } from "./context-policy";
import type { ChatNode, Provider } from "./types";

export async function readContextTurns(provider: Provider, turns: PlannedTurn[]) {
  if (!activeModel(provider)?.vision && needsVision(turns.at(-1)?.files ?? []))
    throw new Error(visionHint);
  return Promise.all(turns.map(async ({ role, content, files }) => ({
    role, content, contextPrepared: true, attachments: await readAttachments(files),
  })));
}

export async function chatContext(provider: Provider, history: ChatNode[]) {
  return readContextTurns(provider, planContext(provider, history).turns);
}
