export type Role = "user" | "assistant";
export type SendMode = "standard" | "scaled" | "followup";
export interface Source {
  title: string;
  url: string;
  snippet: string;
}
export interface ChatAttachment {
  id: string;
  name: string;
  kind: "text" | "image" | "pdf";
  mime: string;
  size: number;
}
export interface AttachmentData {
  file: ChatAttachment;
  /** Decoded text or raw base64 for binary content. */
  data: string;
}
export interface TokenUsage {
  total?: number;
  input?: number;
  output?: number;
  cached?: number;
  cacheWrite?: number;
  reasoning?: number;
}
export interface ReplyStats {
  provider: string;
  elapsedMs: number;
  firstTextMs?: number;
  firstSummaryMs?: number;
  contextNote?: string;
  fastRequested?: boolean;
  reportedTier?: string;
  usage?: TokenUsage;
}
export interface ChatNode {
  id: string;
  parentId: string | null;
  childrenIds: string[];
  role: Role;
  text: string;
  created: number;
  model?: string;
  reasoningSummary?: string;
  sources?: Source[];
  attachments?: ChatAttachment[];
  interrupted?: boolean;
  /** The preceding assistant turn was in scope when the user requested the same cast. */
  keepPreviousCast?: boolean;
  /** Latest prompt state after visual iteration on this assistant reply. */
  revisedImage?: {
    prompt: string;
    negative?: string;
    characters?: { prompt: string; negative?: string }[];
    note?: string;
    round?: number;
    total?: number;
  };
  stats?: ReplyStats;
}
export interface Branch {
  id: string;
  name: string;
  leafId: string | null;
  digest?: ContextDigest;
}
export interface ContextDigest {
  throughId: string;
  text: string;
}
export interface Session {
  id: string;
  name: string;
  system: string;
  sendMode?: SendMode;
  nodes: Record<string, ChatNode>;
  branches: Branch[];
  activeBranchId: string;
  activeLeafId: string | null;
  promptTemplateId?: string;
  planMode?: boolean;
  promptFormat?: boolean;
}
export type Protocol = "openai" | "openai-responses" | "anthropic" | "gemini";
export type ReasoningEffort =
  | ""
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra";
export interface ChatModel {
  id: string;
  vision: boolean;
  reasoningEffort?: ReasoningEffort;
  requestReasoningSummary?: boolean;
  requestFast?: boolean;
  continueResponses?: boolean;
  contextTokens?: number;
}
export interface ContextCompression {
  enabled: boolean;
  thresholdTokens: number;
  thresholdMiB: number;
  keepRecent: number;
}
export interface Provider {
  id: string;
  name: string;
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  models?: ChatModel[];
  headers: string;
  temperature: string;
  topP: string;
  maxTokens: string;
  context: number;
  contextCompression?: ContextCompression;
  stream: boolean;
  streamUsage?: boolean;
  reasoningEffort?: ReasoningEffort;
}
export type SearchKeyPick = "round-robin" | "order";
export type SearchMode = "fallback" | "mix";
export interface SearchProvider {
  id: string;
  name: string;
  url: string;
  method: "GET" | "POST";
  apiKey: string;
  headers: string;
  body: string;
  resultsPath: string;
  titlePath: string;
  urlPath: string;
  snippetPath: string;
  enabled?: boolean;
  keyPick?: SearchKeyPick;
}
export interface Template {
  id: string;
  name: string;
  text: string;
}
export interface ChatState {
  kind: "nai5-chat";
  version: 1;
  sessions: Session[];
  sessionId: string;
  providers: Provider[];
  providerId: string;
  searchProviders: SearchProvider[];
  searchId: string;
  templates: Template[];
  searchOn: boolean;
  searchLimit: number;
  searchMode?: SearchMode;
  customQuery: boolean;
  query: string;
  defaultTemplateId?: string;
}
export interface RollerOutput {
  artists: string;
  combined: string;
  preset: string;
}
export const uid = () =>
  typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
        n.toString(16).padStart(8, "0"),
      ).join("");
