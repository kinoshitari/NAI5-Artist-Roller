import type { IncomingMessage, ServerResponse } from "node:http";
export function handleApiProxy(req: IncomingMessage, res: ServerResponse): Promise<void>;
export function handleProxyFetch(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void>;
