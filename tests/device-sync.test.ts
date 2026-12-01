import { describe, expect, it } from "vitest";
import { append, newSession } from "../src/chat/tree";
import { initialChat } from "../src/chat/storage";
import { initialState, builtin } from "../src/state";
import { fileIndex, makeSnapshot, mergeSnapshot, validateSnapshot } from "../src/sync/merge";
import { inviteUrl, newInvite, parseInvite } from "../src/sync/invite";
import { parseArtistTags } from "../src/imports";

describe("双向收藏与聊天",()=>{
  it("不包含供应商与 Key，同步来源画师后收藏可用，重复不会增加条目",()=>{
    const source=initialState(), chat=initialChat(), dest=initialState();
    const extra=parseArtistTags("sync test artist")[0];
    source.importedArtists=[extra];source.favorites=[builtin[0].id,extra.id];
    source.history[0].favorite=true;source.history[0].note="收藏备注";
    chat.providers[0].apiKey="only-on-this-device";
    chat.sessions=[append(newSession("测例"),"user","完整正文")];
    const raw=JSON.stringify(makeSnapshot(source,chat));
    expect(raw).not.toContain("only-on-this-device");expect(raw).not.toContain('"providers"');
    const otherChat=initialChat();otherChat.providers[0].apiKey="local-side";
    const data=validateSnapshot(JSON.parse(raw),dest);
    const a=mergeSnapshot(dest,otherChat,data),b=mergeSnapshot(a.app,a.chat,data);
    expect(b).toEqual(a);
    expect(a.app.favorites).toContain(extra.id);expect(a.app.importedArtists).toContainEqual(extra);
    expect(a.app.history.find(h=>h.favorite)?.note).toBe("收藏备注");expect(a.chat.providers[0].apiKey).toBe("local-side");
    const invalid={...data,results:[{...data.results[0],combinedText:"损坏"}]};
    expect(()=>validateSnapshot(invalid,dest)).toThrow();
  });
  it("同步后双方离线续写，分歧确定性保留为两个分支，往返不再重复",()=>{
    const app=initialState(),A=initialChat(),B=initialChat();
    const root=append(newSession("共同会话"),"user","起点");
    const left=append(root,"assistant","设备甲"),right=append(root,"assistant","设备乙");
    A.sessions=[left];A.sessionId=left.id;B.sessions=[right];B.sessionId=right.id;
    const a=mergeSnapshot(app,A,makeSnapshot(app,B)),b=mergeSnapshot(app,B,makeSnapshot(app,A));
    const branches=(s:typeof A)=>s.sessions[0].branches.map(b=>[b.id,b.leafId]).sort();
    expect(branches(a.chat)).toHaveLength(2);expect(branches(a.chat)).toEqual(branches(b.chat));
    expect(a.chat.sessions[0].activeLeafId).toBe(left.activeLeafId);expect(b.chat.sessions[0].activeLeafId).toBe(right.activeLeafId);
    expect(mergeSnapshot(app,a.chat,makeSnapshot(app,b.chat)).chat).toEqual(a.chat);
    const r=structuredClone(right);r.nodes[root.activeLeafId!].text="冲突";
    expect(()=>mergeSnapshot(app,A,{...makeSnapshot(app,B),sessions:[r]})).toThrow(/未覆盖/);
  });
  it("接续既有会话，不覆盖自己的供应商、其他会话或未收藏的历史",()=>{
    const app=initialState(),chat=initialChat(),r=append(newSession("工作"),"user","开始");
    const first=append(r,"assistant","继续"),other=append(newSession("保留"),"user","本机");
    chat.sessions=[r,other];chat.sessionId=r.id;
    const s=mergeSnapshot(app,chat,{...makeSnapshot(app,chat),sessions:[first]});
    expect(s.chat.sessions[0].activeLeafId).toBe(first.activeLeafId);expect(s.chat.sessions[1]).toEqual(other);
    expect(s.app.history).toEqual(app.history);
  });
  it("较新的收藏注释可以清空旧注释；超出收藏容量报错而不移除收藏",()=>{
    const app=initialState(),chat=initialChat();const h={...app.history[0],favorite:true,note:"旧备注"};
    app.history=[h];
    const snap={...makeSnapshot(app,chat),results:[{...h,note:undefined,favoriteEditedAt:123}]};
    expect(mergeSnapshot(app,chat,snap).app.history[0].note).toBeUndefined();
    app.history=Array.from({length:50},(_,i)=>({...h,id:String(i)}));
    expect(()=>mergeSnapshot(app,chat,snap)).toThrow(/50/);
    expect(app.history.every(x=>x.favorite)).toBe(true);
  });
  it("损坏分支、附件编号冲突、外部链接都不能接受",()=>{
    const app=initialState(),chat=initialChat(),file={id:"photo",kind:"text" as const,mime:"text/plain",name:"A.txt",size:10};
    const session=append(newSession("A"),"user","",{attachments:[file]});
    const other=append(newSession("B"),"user","",{attachments:[{...file,name:"B.txt"}]});
    expect(()=>fileIndex([session,other])).toThrow();
    const broken=structuredClone(session);broken.activeLeafId="missing";expect(()=>validateSnapshot({...makeSnapshot(app,chat),sessions:[broken]},app)).toThrow();
    const invite=newInvite();expect(parseInvite(inviteUrl(invite))).toEqual(invite);expect(parseInvite(inviteUrl(invite,true))).toEqual(invite);
    expect(new URL(inviteUrl(invite)).search).toBe("");expect(()=>parseInvite("https://example.org/"+new URL(inviteUrl(invite)).hash)).toThrow();
  });
});
