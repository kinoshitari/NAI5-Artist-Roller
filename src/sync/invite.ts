export const webHome = "https://kinoshitari.github.io/NAI5-Artist-Roller/";
export const inviteLifetime = 10 * 60_000;
export interface Invite { id: string; key: string }
export function newInvite(): Invite {
  const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
  const id = Array.from(random(16), b => b.toString(16).padStart(2, "0")).join("");
  const key = btoa(String.fromCharCode(...random(32))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return { id, key };
}
export function inviteUrl(invite: Invite, app = false) {
  return (app ? "nai5roller://sync" : webHome) + "#sync=1." + invite.id + "." + invite.key;
}
export function parseInvite(raw: string): Invite {
  const url = new URL(raw.trim());
  if (!(url.origin === new URL(webHome).origin && url.pathname === new URL(webHome).pathname ||
    url.protocol === "nai5roller:" && url.host === "sync"))
    throw new Error("请使用画师串生成的同步邀请链接");
  const parts = /^#sync=1\.([0-9a-f]{32})\.([\w-]{43})$/.exec(url.hash);
  if (!parts) throw new Error("同步链接不完整，请重新复制或扫码");
  return { id: parts[1], key: parts[2] };
}
