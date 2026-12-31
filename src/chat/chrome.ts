export const CHAT_CHROME_KEY = "nai5-chat-chrome-v1";

export interface ChatChromeState {
  topCollapsed: boolean;
  railCollapsed: boolean;
  composeCollapsed: boolean;
  toolsCollapsed: boolean;
}

export const defaultChatChrome: ChatChromeState = {
  topCollapsed: false,
  railCollapsed: false,
  composeCollapsed: false,
  toolsCollapsed: false,
};

export function loadChatChrome(): ChatChromeState {
  try {
    const raw = localStorage.getItem(CHAT_CHROME_KEY);
    if (!raw) return { ...defaultChatChrome };
    const parsed = JSON.parse(raw) as Partial<ChatChromeState>;
    return {
      topCollapsed: parsed.topCollapsed === true,
      railCollapsed: parsed.railCollapsed === true,
      composeCollapsed: parsed.composeCollapsed === true,
      toolsCollapsed: parsed.toolsCollapsed === true,
    };
  } catch {
    return { ...defaultChatChrome };
  }
}

export function saveChatChrome(next: ChatChromeState): void {
  try {
    localStorage.setItem(CHAT_CHROME_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage quota failures */
  }
}
