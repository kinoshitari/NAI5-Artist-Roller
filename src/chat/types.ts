export type Role = "user" | "assistant";
export interface Source {
  title: string;
  url: string;
  snippet: string;
}
export interface ChatNode {
  id: string;
  parentId: string | null;
  childrenIds: string[];
  role: Role;
  text: string;
  created: number;
  model?: string;
  sources?: Source[];
  interrupted?: boolean;
}
export interface Branch {
  id: string;
  name: string;
  leafId: string | null;
}
export interface Session {
  id: string;
  name: string;
  system: string;
  nodes: Record<string, ChatNode>;
  branches: Branch[];
  activeBranchId: string;
  activeLeafId: string | null;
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
export interface Provider {
  id: string;
  name: string;
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  headers: string;
  temperature: string;
  topP: string;
  maxTokens: string;
  context: number;
  stream: boolean;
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
