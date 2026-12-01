import type { Protocol, ReplyStats, TokenUsage } from "./types";

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Fields)
    : undefined;
const count = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
const sum = (a?: number, b?: number) =>
  a !== undefined && b !== undefined ? a + b : undefined;

// Stream packets report running totals. Claude also splits input and output over two events.
export function usageReader(protocol: Protocol) {
  const raw: Fields = Object.create(null);
  return (packet: unknown): TokenUsage | undefined => {
    const event = fields(packet);
    if (!event) return;
    const reported = fields(
      protocol === "gemini"
        ? event.usageMetadata
        : protocol === "openai-responses"
          ? (fields(event.response)?.usage ?? event.usage)
          : protocol === "anthropic"
            ? (fields(event.message)?.usage ?? event.usage)
            : event.usage,
    );
    if (!reported) return;
    for (const [key, value] of Object.entries(reported)) {
      if (value != null)
        raw[key] = fields(value)
          ? { ...fields(raw[key]), ...fields(value) }
          : value;
    }
    let usage: TokenUsage;
    if (protocol === "anthropic") {
      const fresh = count(raw.input_tokens),
        cached = count(raw.cache_read_input_tokens);
      const cacheWrite = count(raw.cache_creation_input_tokens),
        output = count(raw.output_tokens);
      const input =
        fresh === undefined
          ? undefined
          : fresh + (cached ?? 0) + (cacheWrite ?? 0);
      usage = { input, output, cached, cacheWrite, total: sum(input, output) };
    } else if (protocol === "gemini") {
      const answers = count(raw.candidatesTokenCount),
        reasoning = count(raw.thoughtsTokenCount);
      usage = {
        input: count(raw.promptTokenCount),
        output: answers === undefined ? undefined : answers + (reasoning ?? 0),
        total: count(raw.totalTokenCount),
        cached: count(raw.cachedContentTokenCount),
        reasoning,
      };
    } else {
      const responses = protocol === "openai-responses";
      const inDetails = fields(
        responses ? raw.input_tokens_details : raw.prompt_tokens_details,
      );
      const outDetails = fields(
        responses ? raw.output_tokens_details : raw.completion_tokens_details,
      );
      const input = count(responses ? raw.input_tokens : raw.prompt_tokens);
      const output = count(
        responses ? raw.output_tokens : raw.completion_tokens,
      );
      usage = {
        input,
        output,
        total: count(raw.total_tokens) ?? sum(input, output),
        cached:
          count(inDetails?.cached_tokens) ?? count(raw.prompt_cache_hit_tokens),
        cacheWrite: count(inDetails?.cache_write_tokens),
        reasoning: count(outDetails?.reasoning_tokens),
      };
    }
    const entries = Object.entries(usage).filter(
      ([, value]) => value !== undefined,
    );
    return entries.length ? Object.fromEntries(entries) : undefined;
  };
}

export function validReplyStats(value: unknown): value is ReplyStats {
  const s = fields(value);
  const elapsed = count(s?.elapsedMs);
  if (!s || typeof s.provider !== "string" || elapsed === undefined)
    return false;
  if (s.contextNote !== undefined && typeof s.contextNote !== "string") return false;
  if (s.fastRequested !== undefined && typeof s.fastRequested !== "boolean") return false;
  if (s.reportedTier !== undefined && typeof s.reportedTier !== "string") return false;
  for (const value of [s.firstTextMs, s.firstSummaryMs]) {
    if (value === undefined) continue;
    const first = count(value);
    if (first === undefined || first > elapsed) return false;
  }
  if (s.usage === undefined) return true;
  const usage = fields(s.usage);
  return (
    !!usage &&
    Object.keys(usage).length > 0 &&
    Object.entries(usage).every(
      ([key, value]) =>
        [
          "total",
          "input",
          "output",
          "cached",
          "cacheWrite",
          "reasoning",
        ].includes(key) && count(value) !== undefined,
    )
  );
}
