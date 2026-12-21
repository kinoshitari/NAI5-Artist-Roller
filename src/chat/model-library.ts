import type { ChatModel, Provider } from "./types";

// The original single model and its effort are also the active selection in v1 backups.
export function providerModels(p: Provider): ChatModel[] {
  if (p.models) return p.models;
  return p.model.trim()
    ? [
        {
          id: p.model.trim(),
          vision: false,
          reasoningEffort: p.reasoningEffort,
        },
      ]
    : [];
}

export function activeModel(p: Provider) {
  return providerModels(p).find((m) => m.id === p.model.trim());
}

export function usesFastTier(p: Provider) {
  return p.protocol === "openai-responses" && activeModel(p)?.requestFast === true;
}

export function usesResponseContinuation(p: Provider) {
  // An intermediary can accept previous_response_id but silently ignore it.
  // Replacing actual messages must be an explicit choice for this model.
  return p.protocol === "openai-responses" && activeModel(p)?.continueResponses === true;
}

export function usesResponseCacheKey(p: Provider) {
  if (p.protocol !== "openai-responses") return false;
  const configured = activeModel(p)?.continueResponses;
  if (configured !== undefined) return configured;
  if (!p.model.startsWith("codex/")) return false;
  try {
    const url = new URL(p.baseUrl.trim());
    const local = /^(?:localhost|\[::1\]|(?:127|10)(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2})$/.test(url.hostname);
    return local && url.port === "3425" && ["/v1", "/v1/"].includes(url.pathname);
  } catch {
    return false;
  }
}

export function selectModel(p: Provider, id: string): Provider {
  const models = providerModels(p);
  const model = models.find((m) => m.id === id);
  return {
    ...p,
    models,
    model: model?.id ?? "",
    reasoningEffort: model?.reasoningEffort ?? "",
  };
}

export function addModels(p: Provider, ids: string[]): Provider {
  const models = new Map(providerModels(p).map((m) => [m.id, m]));
  for (const raw of ids) {
    const id = raw.trim();
    if (id && !models.has(id)) models.set(id, { id, vision: false });
  }
  const next = { ...p, models: [...models.values()] };
  return selectModel(next, p.model.trim() || next.models[0]?.id || "");
}

export function removeActiveModel(p: Provider): Provider {
  const models = providerModels(p).filter((m) => m.id !== p.model.trim());
  return selectModel({ ...p, models }, models[0]?.id ?? "");
}

export function configureModel(
  p: Provider,
  settings: Partial<Omit<ChatModel, "id">>,
): Provider {
  const models = providerModels(p).map((m) =>
    m.id === p.model.trim() ? { ...m, ...settings } : m,
  );
  return selectModel({ ...p, models }, p.model.trim());
}
