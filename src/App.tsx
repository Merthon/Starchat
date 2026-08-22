import { ClipboardEvent, FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

type Profile = { id: string; username: string; songyu_id: string };
type Friend = Profile & { online: boolean };
type FriendRequest = { id: string; note: string; created_at: string; user_id: string; username: string; songyu_id: string };
type GroupInvite = { id: string; created_at: string; group_id: string; name: string; inviter_id: string; inviter_name: string; member_count: number };
type Conversation = { id: string; user_id: string; username: string; songyu_id: string; last_message: string; last_at: string; unread: number; can_message: boolean };
type PrivateGroup = { id: string; name: string; owner_id: string; role: string; member_count: number; last_message: string; last_at: string; unread: number };
type GroupMember = Profile & { role: string; joined_at: string; online: boolean };
type ChatMessage = { id: string; conversation_id?: string; group_id?: string; user_id: string; username: string; content: string; message_type?: "text" | "image" | "voice"; image_url?: string | null; audio_url?: string | null; audio_duration?: number | null; created_at: string; expires_at?: string };
type ChatTarget = { kind: "direct"; id: string; title: string; userId: string; songyuId: string; canMessage: boolean } | { kind: "group"; id: string; title: string; ownerId: string; memberCount: number };
type SearchResult = Profile & { is_friend: boolean; request_status: "incoming" | "outgoing" | null };

const CLIENT_VERSION = "2026.08.22-voice-session";

function logClient(event: string, details: Record<string, unknown> = {}) {
  void fetch("/api/client-log", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", keepalive: true, body: JSON.stringify({ event, version: CLIENT_VERSION, details }) }).catch(() => undefined);
}
function avatarColor(name: string) {
  const colors = ["#315b4b", "#b36b45", "#526b8e", "#8b5d6e", "#827044", "#536d63"];
  return colors[[...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % colors.length];
}
function formatTime(value: string) { return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value)); }
function timeAgo(value: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" }).format(new Date(value));
}

export default function Home() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [authMode, setAuthMode] = useState<"register" | "login">("register");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [section, setSection] = useState<"messages" | "contacts" | "me">("messages");
  const [friends, setFriends] = useState<Friend[]>([]);
  const [incoming, setIncoming] = useState<FriendRequest[]>([]);
  const [outgoing, setOutgoing] = useState<FriendRequest[]>([]);
  const [groupInvites, setGroupInvites] = useState<GroupInvite[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [groups, setGroups] = useState<PrivateGroup[]>([]);
  const [activeChat, setActiveChat] = useState<ChatTarget | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [groupMembers, setGroupMembers] = useState<GroupMember[]>([]);
  const [draft, setDraft] = useState("");
  const [sendBusy, setSendBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [selectedImage, setSelectedImage] = useState<File | null>(null);
  const [selectedImageUrl, setSelectedImageUrl] = useState("");
  const [voiceBlob, setVoiceBlob] = useState<Blob | null>(null);
  const [voicePreviewUrl, setVoicePreviewUrl] = useState("");
  const [voiceDuration, setVoiceDuration] = useState(0);
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [lightboxUrl, setLightboxUrl] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [songyuQuery, setSongyuQuery] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const [searchBusy, setSearchBusy] = useState(false);
  const [requestNote, setRequestNote] = useState("");
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [selectedFriendIds, setSelectedFriendIds] = useState<string[]>([]);
  const [actionBusy, setActionBusy] = useState("");
  const messageScrollRef = useRef<HTMLDivElement>(null);
  const channelRef = useRef<EventSource | null>(null);
  const inboxRef = useRef<EventSource | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const microphoneStreamRef = useRef<MediaStream | null>(null);
  const recordingTimerRef = useRef<number | null>(null);
  const recordingStartedRef = useRef(0);
  const discardRecordingRef = useRef(false);

  const notificationCount = incoming.length + groupInvites.length;
  const unreadCount = conversations.reduce((sum, item) => sum + Number(item.unread || 0), 0) + groups.reduce((sum, item) => sum + Number(item.unread || 0), 0);

  useEffect(() => {
    const viewport = window.visualViewport;
    let largestViewportHeight = Math.max(window.innerHeight, viewport?.height || 0);
    const sync = () => {
      const height = Math.round(viewport?.height || window.innerHeight);
      const offsetTop = Math.max(0, Math.round(viewport?.offsetTop || 0));
      const focused = document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement;
      if (!focused) largestViewportHeight = Math.max(largestViewportHeight, window.innerHeight, height);
      document.documentElement.style.setProperty("--app-height", `${height}px`);
      document.documentElement.style.setProperty("--app-top", `${offsetTop}px`);
      document.documentElement.classList.toggle("keyboard-open", focused && height < largestViewportHeight - 120);
    };
    sync(); window.addEventListener("resize", sync); window.addEventListener("orientationchange", sync); viewport?.addEventListener("resize", sync); viewport?.addEventListener("scroll", sync);
    return () => { window.removeEventListener("resize", sync); window.removeEventListener("orientationchange", sync); viewport?.removeEventListener("resize", sync); viewport?.removeEventListener("scroll", sync); document.documentElement.classList.remove("keyboard-open"); };
  }, []);

  async function refreshAll() {
    const responses = await Promise.all([
      fetch("/api/friends", { credentials: "same-origin" }),
      fetch("/api/friend-requests", { credentials: "same-origin" }),
      fetch("/api/group-invites", { credentials: "same-origin" }),
      fetch("/api/dm/conversations", { credentials: "same-origin" }),
      fetch("/api/groups", { credentials: "same-origin" }),
    ]);
    if (responses[0].ok) setFriends((await responses[0].json()).friends || []);
    if (responses[1].ok) { const data = await responses[1].json(); setIncoming(data.incoming || []); setOutgoing(data.outgoing || []); }
    if (responses[2].ok) setGroupInvites((await responses[2].json()).invites || []);
    if (responses[3].ok) {
      const next = (await responses[3].json()).conversations || [];
      setConversations(next);
      setActiveChat((current) => current?.kind === "direct" ? (() => { const found = next.find((item: Conversation) => item.id === current.id); return found ? { kind: "direct", id: found.id, title: found.username, userId: found.user_id, songyuId: found.songyu_id, canMessage: found.can_message } : current; })() : current);
    }
    if (responses[4].ok) {
      const next = (await responses[4].json()).groups || [];
      setGroups(next);
      setActiveChat((current) => current?.kind === "group" ? (() => { const found = next.find((item: PrivateGroup) => item.id === current.id); return found ? { kind: "group", id: found.id, title: found.name, ownerId: found.owner_id, memberCount: found.member_count } : current; })() : current);
    }
  }

  useEffect(() => {
    logClient("app_loaded");
    fetch("/api/me", { credentials: "same-origin" }).then(async (response) => { if (response.ok) setProfile((await response.json()).user); }).finally(() => setCheckingSession(false));
  }, []);

  useEffect(() => {
    if (!profile) return;
    void refreshAll();
    const inbox = new EventSource("/api/inbox/events");
    inbox.addEventListener("refresh", () => void refreshAll());
    inboxRef.current = inbox;
    const timer = window.setInterval(() => void refreshAll(), 60_000);
    return () => { window.clearInterval(timer); inbox.close(); inboxRef.current = null; };
  }, [profile]);

  useEffect(() => {
    if (!profile || !activeChat) { setMessages([]); setGroupMembers([]); return; }
    let cancelled = false;
    const chat = activeChat;
    setMessages([]); setNotice("");
    async function connect() {
      const endpoint = chat.kind === "direct" ? `/api/dm/messages?conversationId=${encodeURIComponent(chat.id)}` : `/api/group/messages?groupId=${encodeURIComponent(chat.id)}`;
      const response = await fetch(endpoint, { credentials: "same-origin" });
      if (!response.ok) { const data = await response.json(); if (!cancelled) setNotice(data.error || "无法打开这段聊天"); return; }
      const data = await response.json(); if (!cancelled) setMessages(data.messages || []);
      if (chat.kind === "group") await loadGroupMembers(chat.id);
      if (cancelled) return;
      const events = new EventSource(chat.kind === "direct" ? `/api/dm/events?conversationId=${encodeURIComponent(chat.id)}` : `/api/group/events?groupId=${encodeURIComponent(chat.id)}`);
      events.addEventListener("message", (event) => { const incomingMessage = JSON.parse((event as MessageEvent).data) as ChatMessage; setMessages((current) => current.some((item) => item.id === incomingMessage.id) ? current : [...current, incomingMessage]); void refreshAll(); });
      events.addEventListener("expired", (event) => { const ids = new Set((JSON.parse((event as MessageEvent).data).ids || []) as string[]); setMessages((current) => current.filter((item) => !ids.has(item.id))); });
      events.addEventListener("members", () => { if (chat.kind === "group") void loadGroupMembers(chat.id); });
      events.addEventListener("group", (event) => { const data = JSON.parse((event as MessageEvent).data); setActiveChat((current) => current?.kind === "group" && current.id === chat.id ? { ...current, title: data.name || current.title } : current); void refreshAll(); });
      const closeChat = () => { setNotice("你已不在这个群聊中"); setActiveChat(null); setShowDetails(false); void refreshAll(); };
      events.addEventListener("membership_removed", closeChat); events.addEventListener("group_closed", closeChat);
      channelRef.current = events;
      void refreshAll();
    }
    void connect();
    return () => { cancelled = true; channelRef.current?.close(); channelRef.current = null; };
  }, [activeChat?.id, activeChat?.kind, profile]);

  useEffect(() => {
    const scroller = messageScrollRef.current; if (!scroller) return;
    const frame = window.requestAnimationFrame(() => scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" }));
    return () => window.cancelAnimationFrame(frame);
  }, [messages]);
  useEffect(() => () => { if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl); }, [selectedImageUrl]);
  useEffect(() => () => { if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl); }, [voicePreviewUrl]);
  useEffect(() => () => {
    if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
    if (recorderRef.current?.state === "recording") { discardRecordingRef.current = true; recorderRef.current.stop(); }
    microphoneStreamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  async function loadGroupMembers(groupId: string) {
    const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/members`, { credentials: "same-origin" });
    if (response.ok) setGroupMembers((await response.json()).members || []);
  }

  async function handleAuth(event: FormEvent) {
    event.preventDefault(); setAuthMessage("");
    if (username.trim().length < 2 || password.length < 6) return setAuthMessage("昵称至少 2 个字，密码至少 6 位哦");
    setAuthBusy(true);
    try {
      const response = await fetch(`/api/${authMode}`, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ username: username.trim(), password }) });
      const data = await response.json(); if (!response.ok) setAuthMessage(data.error || "暂时无法进入"); else setProfile(data.user);
    } catch { setAuthMessage("暂时连接不到松林，请稍后再试"); } finally { setAuthBusy(false); }
  }
  async function signOut() { await fetch("/api/logout", { method: "POST", credentials: "same-origin" }); setProfile(null); setActiveChat(null); }

  function resetComposerMedia() { if (recording) cancelRecording(); clearImage(); clearVoice(); setDraft(""); }
  function switchSection(next: "messages" | "contacts" | "me") { setSection(next); setSidebarOpen(false); if (next !== "messages") { resetComposerMedia(); setActiveChat(null); setShowDetails(false); } }
  function openDirect(conversation: Conversation) { resetComposerMedia(); setSection("messages"); setActiveChat({ kind: "direct", id: conversation.id, title: conversation.username, userId: conversation.user_id, songyuId: conversation.songyu_id, canMessage: conversation.can_message }); setSidebarOpen(false); setShowDetails(false); }
  function openGroup(group: PrivateGroup) { resetComposerMedia(); setSection("messages"); setActiveChat({ kind: "group", id: group.id, title: group.name, ownerId: group.owner_id, memberCount: group.member_count }); setSidebarOpen(false); setShowDetails(false); }

  async function startDirect(friend: Friend | Profile) {
    setActionBusy(friend.id); setNotice("");
    try {
      const response = await fetch("/api/dm/conversations", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ recipientId: friend.id }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "暂时无法发起私聊");
      openDirect(data.conversation); await refreshAll();
    } catch (error) { setNotice(error instanceof Error ? error.message : "暂时无法发起私聊"); } finally { setActionBusy(""); }
  }

  async function searchBySongyuId(event: FormEvent) {
    event.preventDefault(); setSearchBusy(true); setSearchResult(null); setNotice("");
    try {
      const response = await fetch(`/api/friends/search?songyuId=${encodeURIComponent(songyuQuery.trim().toUpperCase())}`, { credentials: "same-origin" });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "没有找到这个用户"); setSearchResult(data.user);
    } catch (error) { setNotice(error instanceof Error ? error.message : "搜索失败"); } finally { setSearchBusy(false); }
  }
  async function sendFriendRequest() {
    if (!searchResult) return; setActionBusy(searchResult.id); setNotice("");
    try {
      const response = await fetch("/api/friend-requests", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ recipientId: searchResult.id, note: requestNote }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "好友申请发送失败");
      setSearchResult({ ...searchResult, request_status: "outgoing" }); setRequestNote(""); setNotice("好友申请已经送达"); await refreshAll();
    } catch (error) { setNotice(error instanceof Error ? error.message : "好友申请发送失败"); } finally { setActionBusy(""); }
  }
  async function respondFriend(requestId: string, action: "accept" | "reject") {
    setActionBusy(requestId); const response = await fetch("/api/friend-requests/respond", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ requestId, action }) });
    const data = await response.json(); if (!response.ok) setNotice(data.error || "操作失败"); await refreshAll(); setActionBusy("");
  }
  async function respondInvite(inviteId: string, action: "accept" | "reject") {
    setActionBusy(inviteId); const response = await fetch("/api/group-invites/respond", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ inviteId, action }) });
    const data = await response.json(); if (!response.ok) setNotice(data.error || "操作失败"); await refreshAll(); setActionBusy("");
  }

  async function createGroup(event: FormEvent) {
    event.preventDefault(); setActionBusy("create-group"); setNotice("");
    try {
      const response = await fetch("/api/groups", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ name: groupName, memberIds: selectedFriendIds }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "群聊创建失败");
      setCreateGroupOpen(false); setGroupName(""); setSelectedFriendIds([]); openGroup(data.group); await refreshAll();
    } catch (error) { setNotice(error instanceof Error ? error.message : "群聊创建失败"); } finally { setActionBusy(""); }
  }

  async function inviteFriend(friendId: string) {
    if (activeChat?.kind !== "group") return; setActionBusy(friendId);
    const response = await fetch(`/api/groups/${activeChat.id}/invites`, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ userId: friendId }) });
    const data = await response.json(); setNotice(response.ok ? "群邀请已经送达" : data.error || "邀请失败"); setActionBusy("");
  }
  async function removeGroupMember(userId: string) {
    if (activeChat?.kind !== "group") return; setActionBusy(userId);
    const response = await fetch(`/api/groups/${activeChat.id}/members/${userId}`, { method: "DELETE", credentials: "same-origin" });
    const data = await response.json(); if (!response.ok) setNotice(data.error || "操作失败"); else { await loadGroupMembers(activeChat.id); await refreshAll(); if (userId === profile?.id) setActiveChat(null); } setActionBusy("");
  }
  async function disbandGroup() {
    if (activeChat?.kind !== "group" || !window.confirm("确定解散这个群聊吗？所有成员会立即失去访问权限。")) return;
    const response = await fetch(`/api/groups/${activeChat.id}`, { method: "DELETE", credentials: "same-origin" });
    if (response.ok) { setActiveChat(null); setShowDetails(false); await refreshAll(); } else setNotice((await response.json()).error || "解散失败");
  }
  async function deleteFriend(block = false) {
    if (activeChat?.kind !== "direct" || !window.confirm(block ? "确定拉黑并删除这位好友吗？" : "确定删除这位好友吗？")) return;
    const response = await fetch(block ? "/api/blocks" : `/api/friends/${activeChat.userId}`, { method: block ? "POST" : "DELETE", headers: block ? { "Content-Type": "application/json" } : undefined, credentials: "same-origin", body: block ? JSON.stringify({ userId: activeChat.userId }) : undefined });
    if (response.ok) { setActiveChat({ ...activeChat, canMessage: false }); await refreshAll(); } else setNotice((await response.json()).error || "操作失败");
  }

  async function startRecording() {
    if (recording || sendBusy) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return setNotice("当前浏览器不支持录音，请换用最新版 Safari 或 Chrome");
    setNotice(""); clearImage(); clearVoice();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      microphoneStreamRef.current = stream;
      const candidates = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
      const mimeType = candidates.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 32_000 } : { audioBitsPerSecond: 32_000 });
      const chunks: BlobPart[] = [];
      recorderRef.current = recorder; discardRecordingRef.current = false; recordingStartedRef.current = Date.now(); setRecordingSeconds(0);
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current); recordingTimerRef.current = null;
        stream.getTracks().forEach((track) => track.stop()); microphoneStreamRef.current = null; setRecording(false);
        const duration = Math.max(1, Math.min(60, Math.ceil((Date.now() - recordingStartedRef.current) / 1000)));
        if (discardRecordingRef.current) { discardRecordingRef.current = false; setRecordingSeconds(0); return; }
        const blob = new Blob(chunks, { type: recorder.mimeType || chunks.find((chunk) => chunk instanceof Blob)?.type || "audio/webm" });
        if (!blob.size) return setNotice("没有录到声音，请重新试一次");
        if (blob.size > 2 * 1024 * 1024) return setNotice("语音文件超过 2MB，请录短一点");
        setVoiceBlob(blob); setVoiceDuration(duration); setVoicePreviewUrl(URL.createObjectURL(blob)); setRecordingSeconds(0);
      };
      recorder.onerror = () => { setNotice("录音失败，请重新授权麦克风"); cancelRecording(); };
      recorder.start(250); setRecording(true);
      recordingTimerRef.current = window.setInterval(() => {
        const seconds = Math.min(60, Math.floor((Date.now() - recordingStartedRef.current) / 1000)); setRecordingSeconds(seconds);
        if (seconds >= 60 && recorder.state === "recording") recorder.stop();
      }, 250);
      (document.activeElement as HTMLElement | null)?.blur?.();
    } catch (error) {
      microphoneStreamRef.current?.getTracks().forEach((track) => track.stop()); microphoneStreamRef.current = null;
      setNotice(error instanceof DOMException && error.name === "NotAllowedError" ? "需要允许麦克风权限才能发送语音" : "无法启动录音，请检查麦克风");
    }
  }
  function stopRecording() { if (recorderRef.current?.state === "recording") recorderRef.current.stop(); }
  function cancelRecording() { discardRecordingRef.current = true; if (recorderRef.current?.state === "recording") recorderRef.current.stop(); else { microphoneStreamRef.current?.getTracks().forEach((track) => track.stop()); setRecording(false); } }
  function clearVoice() { if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl); setVoiceBlob(null); setVoicePreviewUrl(""); setVoiceDuration(0); }

  async function sendMessage() {
    if (!profile || !activeChat || sendBusy) return;
    if (activeChat.kind === "direct" && !activeChat.canMessage) return setNotice("你们已不是好友，无法继续发送消息");
    if (recording) return setNotice("请先结束录音");
    const content = draft.trim(); const image = selectedImage; const audio = voiceBlob; if (!content && !image && !audio) return setNotice("请先写点什么、选择图片或录制语音");
    setSendBusy(true); setNotice(""); setUploadProgress(image || audio ? 1 : 0); let optimistic: ChatMessage | null = null;
    try {
      const imageUrl = image ? await uploadImage(image) : null;
      const audioUrl = audio ? await uploadAudio(audio) : null;
      optimistic = { id: `pending-${Date.now()}`, user_id: profile.id, username: profile.username, content, message_type: audioUrl ? "voice" : imageUrl ? "image" : "text", image_url: imageUrl, audio_url: audioUrl, audio_duration: audioUrl ? voiceDuration : null, created_at: new Date().toISOString() };
      setMessages((current) => [...current, optimistic!]);
      const direct = activeChat.kind === "direct";
      const response = await fetch(direct ? "/api/dm/messages" : "/api/group/messages", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify(direct ? { conversationId: activeChat.id, content, imageUrl, audioUrl, audioDuration: voiceDuration } : { groupId: activeChat.id, content, imageUrl, audioUrl, audioDuration: voiceDuration }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "消息发送失败");
      setMessages((current) => { const clean = current.filter((item) => item.id !== optimistic?.id); return clean.some((item) => item.id === data.message.id) ? clean : [...clean, data.message]; });
      setDraft(""); clearImage(); clearVoice(); await refreshAll();
    } catch (error) { if (optimistic) setMessages((current) => current.filter((item) => item.id !== optimistic?.id)); setNotice(error instanceof Error ? error.message : "消息发送失败"); } finally { setSendBusy(false); setUploadProgress(0); }
  }
  function uploadImage(file: File): Promise<string> {
    return new Promise((resolve, reject) => { const request = new XMLHttpRequest(); request.open("POST", "/api/images"); request.withCredentials = true; request.setRequestHeader("Content-Type", file.type); request.upload.onprogress = (event) => { if (event.lengthComputable) setUploadProgress(Math.round(event.loaded / event.total * 100)); }; request.onerror = () => reject(new Error("图片上传失败")); request.onload = () => { try { const data = JSON.parse(request.responseText || "{}"); request.status >= 200 && request.status < 300 ? resolve(data.imageUrl) : reject(new Error(data.error || "图片上传失败")); } catch { reject(new Error("图片上传响应异常")); } }; request.send(file); });
  }
  function uploadAudio(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => { const request = new XMLHttpRequest(); request.open("POST", "/api/audio"); request.withCredentials = true; request.setRequestHeader("Content-Type", blob.type || "application/octet-stream"); request.upload.onprogress = (event) => { if (event.lengthComputable) setUploadProgress(Math.round(event.loaded / event.total * 100)); }; request.onerror = () => reject(new Error("语音上传失败")); request.onload = () => { try { const data = JSON.parse(request.responseText || "{}"); request.status >= 200 && request.status < 300 ? resolve(data.audioUrl) : reject(new Error(data.error || "语音上传失败")); } catch { reject(new Error("语音上传响应异常")); } }; request.send(blob); });
  }
  function chooseImage(file?: File) { if (!file) return; if (!["image/jpeg","image/png","image/webp","image/gif"].includes(file.type)) return setNotice("只支持 JPEG、PNG、WebP 和 GIF 图片"); if (file.size > 2 * 1024 * 1024) return setNotice("图片不能超过 2MB"); clearVoice(); if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl); setSelectedImage(file); setSelectedImageUrl(URL.createObjectURL(file)); }
  function clearImage() { if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl); setSelectedImage(null); setSelectedImageUrl(""); if (fileInputRef.current) fileInputRef.current.value = ""; }
  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) { const image = [...event.clipboardData.files].find((file) => file.type.startsWith("image/")); if (image) { event.preventDefault(); chooseImage(image); } }
  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void sendMessage(); } }

  const orderedThreads = useMemo(() => [
    ...groups.map((item) => ({ type: "group" as const, value: item, at: item.last_at })),
    ...conversations.map((item) => ({ type: "direct" as const, value: item, at: item.last_at })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()), [groups, conversations]);
  const inviteableFriends = activeChat?.kind === "group" ? friends.filter((friend) => !groupMembers.some((member) => member.id === friend.id)) : [];

  if (checkingSession) return <main className="loading-screen"><div className="brand-mark">松</div><p>正在走进松林…</p></main>;
  if (!profile) return (
    <main className="auth-page">
      <section className="auth-story"><div className="story-orb orb-one" /><div className="story-orb orb-two" /><div className="story-content"><div className="story-brand"><span className="brand-mark">松</span><span>松语</span></div><p className="eyebrow">SONGYU · PRIVATE CHAT</p><h1>只和认识的人，<br />认真说此刻的话。</h1><p className="story-copy">通过松语号添加好友，开启一对一私聊，或邀请好友建立只属于你们的房间。</p><div className="story-room-preview"><span>🔒</span><span><strong>没有公共房间</strong> · 所有聊天都有明确成员</span></div></div><p className="story-quote">“关系由你确认，边界由系统守护。”</p></section>
      <section className="auth-panel"><div className="auth-box"><div className="mobile-brand"><span className="brand-mark">松</span><span>松语</span></div><p className="eyebrow">欢迎来到松语</p><h2>{authMode === "register" ? "创建你的松林名片" : "欢迎回来"}</h2><p className="auth-intro">新账号只有你自己，添加好友后才会出现联系人。</p><div className="auth-tabs"><button type="button" className={authMode === "register" ? "active" : ""} onClick={() => setAuthMode("register")}>注册</button><button type="button" className={authMode === "login" ? "active" : ""} onClick={() => setAuthMode("login")}>登录</button></div><form onSubmit={handleAuth} className="auth-form"><label>你的昵称<div className="input-wrap"><span>@</span><input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="例如：山间来信" maxLength={18} autoFocus /></div></label><label>密码<div className="input-wrap"><span>·</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="至少 6 位" minLength={6} maxLength={72} /></div></label>{authMessage && <p className="form-message">{authMessage}</p>}<button className="primary-button" disabled={authBusy}>{authBusy ? "请稍等…" : authMode === "register" ? "创建账号" : "继续聊天"}<span>→</span></button></form><p className="privacy-note">注册后会自动生成唯一的松语号。</p></div></section>
    </main>
  );

  return (
    <main className={`chat-shell private-shell ${showDetails && activeChat ? "with-detail" : ""}`}>
      <aside className={`room-sidebar private-sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-brand"><span className="brand-mark small">松</span><div><strong>松语</strong><small>PRIVATE CHAT</small></div><button className="mobile-close" onClick={() => setSidebarOpen(false)}>×</button></div>
        <nav className="main-tabs">
          <button className={section === "messages" ? "active" : ""} onClick={() => switchSection("messages")}><span>✉</span><small>消息</small>{unreadCount > 0 && <i>{unreadCount > 99 ? "99+" : unreadCount}</i>}</button>
          <button className={section === "contacts" ? "active" : ""} onClick={() => switchSection("contacts")}><span>♧</span><small>通讯录</small>{notificationCount > 0 && <i>{notificationCount}</i>}</button>
          <button className={section === "me" ? "active" : ""} onClick={() => switchSection("me")}><span>人</span><small>我</small></button>
        </nav>
        <div className="sidebar-scroll">
          {section === "messages" && <><div className="sidebar-heading"><span>最近消息</span><button onClick={() => setCreateGroupOpen(true)} title="发起群聊">＋</button></div><div className="thread-list">{orderedThreads.length === 0 && <div className="sidebar-empty">还没有聊天<br />先去通讯录添加好友吧</div>}{orderedThreads.map((thread) => thread.type === "direct" ? <button key={`d-${thread.value.id}`} className={`thread-item ${activeChat?.kind === "direct" && activeChat.id === thread.value.id ? "active" : ""}`} onClick={() => openDirect(thread.value)}><span className="avatar" style={{ background: avatarColor(thread.value.username) }}>{thread.value.username.slice(0,1)}</span><span><strong>{thread.value.username}</strong><small>{thread.value.last_message}</small></span><time>{timeAgo(thread.value.last_at)}</time>{thread.value.unread > 0 && <i>{thread.value.unread}</i>}</button> : <button key={`g-${thread.value.id}`} className={`thread-item ${activeChat?.kind === "group" && activeChat.id === thread.value.id ? "active" : ""}`} onClick={() => openGroup(thread.value)}><span className="group-avatar">群</span><span><strong>{thread.value.name}</strong><small>{thread.value.last_message}</small></span><time>{timeAgo(thread.value.last_at)}</time>{thread.value.unread > 0 && <i>{thread.value.unread}</i>}</button>)}</div></>}
          {section === "contacts" && <><div className="sidebar-heading"><span>我的好友</span><small>{friends.length}</small></div><div className="contact-list">{friends.length === 0 && <div className="sidebar-empty">通讯录还是空的</div>}{friends.map((friend) => <button key={friend.id} onClick={() => void startDirect(friend)}><span className="avatar" style={{ background: avatarColor(friend.username) }}>{friend.username.slice(0,1)}</span><span><strong>{friend.username}</strong><small>{friend.songyu_id}</small></span><i className={friend.online ? "" : "offline"} /></button>)}</div></>}
          {section === "me" && <div className="sidebar-me"><span className="avatar" style={{ background: avatarColor(profile.username) }}>{profile.username.slice(0,1)}</span><strong>{profile.username}</strong><small>{profile.songyu_id}</small></div>}
        </div>
        <div className="retention-note"><span>⌛</span><div><strong>12 小时后自动销毁</strong><p>私聊和群聊都不保留长期记录。</p></div></div>
        <div className="my-profile"><span className="avatar" style={{ background: avatarColor(profile.username) }}>{profile.username.slice(0,1)}</span><span><strong>{profile.username}</strong><small>{profile.songyu_id}</small></span><button onClick={signOut}>↗</button></div>
      </aside>
      {sidebarOpen && <button className="mobile-overlay" onClick={() => setSidebarOpen(false)} />}

      <section className={`conversation private-conversation ${section !== "messages" || !activeChat ? "home-mode" : ""}`}>
        {section === "messages" && activeChat ? <>
          <header className="chat-header"><button className="mobile-menu" onClick={() => setSidebarOpen(true)}>☰{unreadCount > 0 && <i />}</button>{activeChat.kind === "group" ? <span className="group-avatar header-group">群</span> : <span className="avatar header-avatar" style={{ background: avatarColor(activeChat.title) }}>{activeChat.title.slice(0,1)}</span>}<div className="header-copy"><h1>{activeChat.title}</h1><p>🔒 {activeChat.kind === "group" ? `${activeChat.memberCount} 位成员 · 新成员看不到加入前消息` : `${activeChat.songyuId} · 仅双方可见`}</p></div><span className="retention-pill">12h 自毁</span><button className="people-toggle" onClick={() => setShowDetails((value) => !value)}>{activeChat.kind === "group" ? "群成员" : "好友资料"}</button></header>
          <div className="message-scroll" ref={messageScrollRef}><div className="date-divider"><span>最近 12 小时</span></div><div className="system-line"><span>✦</span> 这是私密聊天，到期消息会自动消失</div>{messages.length === 0 && <div className="empty-chat"><span>✉</span><strong>这里还没有消息</strong><small>{activeChat.kind === "group" ? "等待好友接受邀请，或先留一句话" : "说声你好，开始聊天吧"}</small></div>}{messages.map((message,index) => { const mine = message.user_id === profile.id; const grouped = index>0 && messages[index-1].user_id===message.user_id && new Date(message.created_at).getTime()-new Date(messages[index-1].created_at).getTime()<300_000; return <article key={message.id} className={`message-row ${mine?"mine":""} ${grouped?"grouped":""}`}>{!mine && !grouped && <span className="avatar message-avatar" style={{ background: avatarColor(message.username) }}>{message.username.slice(0,1)}</span>}<div className="message-body">{!grouped && <div className="message-meta"><strong>{mine?"我":message.username}</strong><time>{formatTime(message.created_at)}</time></div>}{message.image_url && <button className="image-message" onClick={() => setLightboxUrl(message.image_url || "")}><img src={message.image_url} alt="聊天图片" /></button>}{message.audio_url && <div className="voice-message"><span>◖</span><audio controls preload="metadata" src={message.audio_url} /><small>{message.audio_duration || 1}″</small></div>}{message.content && <p className={message.image_url || message.audio_url?"image-caption":""}>{message.content}</p>}</div></article>; })}</div>
          <div className="composer-wrap">{activeChat.kind === "direct" && !activeChat.canMessage ? <div className="chat-disabled">你们已不是好友，无法继续发送消息</div> : <form className="composer" onSubmit={(event) => { event.preventDefault(); void sendMessage(); }}>
            {selectedImageUrl && <div className="selected-image"><img src={selectedImageUrl} alt="待发送" /><div><strong>{selectedImage?.name}</strong><small>{uploadProgress ? `上传 ${uploadProgress}%` : "单图最大 2MB"}</small></div><button type="button" onClick={clearImage}>×</button></div>}
            {recording && <div className="recording-bar"><i /><strong>正在录音 {recordingSeconds}″</strong><span>最长 60 秒</span><button type="button" className="record-stop" onClick={stopRecording}>停止</button><button type="button" className="record-cancel" onClick={cancelRecording}>取消</button></div>}
            {voicePreviewUrl && !recording && <div className="voice-preview"><span>语音 {voiceDuration}″</span><audio controls preload="metadata" src={voicePreviewUrl} /><button type="button" onClick={clearVoice}>×</button></div>}
            <textarea value={draft} disabled={recording} onChange={(event) => { setDraft(event.target.value.slice(0,500)); setNotice(""); }} onKeyDown={handleKey} onPaste={handlePaste} placeholder={recording ? "正在录音…" : `发消息给「${activeChat.title}」…`} rows={1} />
            <div className="composer-actions"><div className="composer-tools"><input ref={fileInputRef} className="file-input" type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={(event) => chooseImage(event.target.files?.[0])} /><button type="button" className="attachment-button" onClick={() => fileInputRef.current?.click()} disabled={recording || Boolean(voiceBlob)}>▧ <span>图片</span></button><button type="button" className={`voice-button ${recording ? "active" : ""}`} onClick={() => void startRecording()} disabled={sendBusy || recording || Boolean(selectedImage) || Boolean(voiceBlob)} aria-label="录制语音">● <span>语音</span></button><span className={notice ? "send-error" : ""}>{notice || `${draft.length}/500 · 语音最长60秒 · 12h自毁`}</span></div><button className="send-button" type="submit" aria-disabled={(!draft.trim()&&!selectedImage&&!voiceBlob)||sendBusy||recording}>{sendBusy?"…":"↑"}</button></div>
          </form>}</div>
        </> : <PrivateHome section={section} profile={profile} friends={friends} incoming={incoming} outgoing={outgoing} groupInvites={groupInvites} notice={notice} songyuQuery={songyuQuery} setSongyuQuery={setSongyuQuery} searchBusy={searchBusy} searchResult={searchResult} requestNote={requestNote} setRequestNote={setRequestNote} actionBusy={actionBusy} onSearch={searchBySongyuId} onSendRequest={sendFriendRequest} onRespondFriend={respondFriend} onRespondInvite={respondInvite} onStartDirect={startDirect} onMenu={() => setSidebarOpen(true)} onCreateGroup={() => setCreateGroupOpen(true)} />}
      </section>

      {activeChat && <aside className={`people-panel detail-panel ${showDetails ? "show" : ""}`}><div className="people-header"><div><span>{activeChat.kind === "group" ? "群聊详情" : "好友资料"}</span></div><button onClick={() => setShowDetails(false)}>×</button></div>{activeChat.kind === "direct" ? <div className="friend-detail"><span className="avatar large" style={{ background: avatarColor(activeChat.title) }}>{activeChat.title.slice(0,1)}</span><h3>{activeChat.title}</h3><code>{activeChat.songyuId}</code><p>只有互为好友时才能发送私信。</p><button className="danger-soft" onClick={() => void deleteFriend(false)}>删除好友</button><button className="danger-link" onClick={() => void deleteFriend(true)}>拉黑并删除</button></div> : <div className="group-detail"><div className="detail-title"><span className="group-avatar">群</span><div><h3>{activeChat.title}</h3><p>{groupMembers.length} 位成员</p></div></div><div className="member-grid">{groupMembers.map((member) => <div key={member.id}><span className="avatar" style={{ background: avatarColor(member.username) }}>{member.username.slice(0,1)}</span><small>{member.username}{member.role === "owner" ? " · 房主" : ""}</small>{activeChat.ownerId === profile.id && member.id !== profile.id && <button onClick={() => void removeGroupMember(member.id)}>×</button>}</div>)}</div>{activeChat.ownerId === profile.id && <><h4>邀请好友</h4><div className="invite-friends">{inviteableFriends.length === 0 && <small>没有可邀请的新好友</small>}{inviteableFriends.map((friend) => <button key={friend.id} onClick={() => void inviteFriend(friend.id)} disabled={actionBusy===friend.id}><span className="avatar" style={{ background: avatarColor(friend.username) }}>{friend.username.slice(0,1)}</span><span>{friend.username}</span><b>邀请</b></button>)}</div><button className="danger-link" onClick={() => void disbandGroup()}>解散群聊</button></>}{activeChat.ownerId !== profile.id && <button className="danger-soft" onClick={() => void removeGroupMember(profile.id)}>退出群聊</button>}</div>}</aside>}

      {createGroupOpen && <div className="modal-backdrop" onClick={() => setCreateGroupOpen(false)}><form className="group-modal" onSubmit={createGroup} onClick={(event) => event.stopPropagation()}><div className="modal-head"><div><p className="eyebrow">PRIVATE GROUP</p><h2>发起私密群聊</h2></div><button type="button" onClick={() => setCreateGroupOpen(false)}>×</button></div><label>群聊名称<input value={groupName} onChange={(event) => setGroupName(event.target.value)} maxLength={30} placeholder="例如：周末登山小队" autoFocus /></label><fieldset><legend>选择好友 <span>{selectedFriendIds.length} 人</span></legend>{friends.length === 0 && <p className="modal-empty">请先通过松语号添加好友</p>}{friends.map((friend) => <label key={friend.id} className="friend-check"><input type="checkbox" checked={selectedFriendIds.includes(friend.id)} onChange={() => setSelectedFriendIds((current) => current.includes(friend.id) ? current.filter((id) => id!==friend.id) : [...current,friend.id])} /><span className="avatar" style={{ background: avatarColor(friend.username) }}>{friend.username.slice(0,1)}</span><span><strong>{friend.username}</strong><small>{friend.songyu_id}</small></span><i>✓</i></label>)}</fieldset><p className="modal-tip">好友确认邀请后才会加入，并且看不到加入前的消息。</p><button className="primary-button" disabled={actionBusy==="create-group" || !groupName.trim() || selectedFriendIds.length===0}>{actionBusy==="create-group"?"正在创建…":"创建并发送邀请"}</button></form></div>}
      {lightboxUrl && <div className="image-lightbox" onClick={() => setLightboxUrl("")}><button>×</button><img src={lightboxUrl} alt="聊天图片大图" onClick={(event) => event.stopPropagation()} /></div>}
    </main>
  );
}

type PrivateHomeProps = {
  section: "messages" | "contacts" | "me"; profile: Profile; friends: Friend[]; incoming: FriendRequest[]; outgoing: FriendRequest[]; groupInvites: GroupInvite[]; notice: string;
  songyuQuery: string; setSongyuQuery: (value: string) => void; searchBusy: boolean; searchResult: SearchResult | null; requestNote: string; setRequestNote: (value: string) => void; actionBusy: string;
  onSearch: (event: FormEvent) => void; onSendRequest: () => void; onRespondFriend: (id: string, action: "accept" | "reject") => void; onRespondInvite: (id: string, action: "accept" | "reject") => void; onStartDirect: (friend: Friend | Profile) => void; onMenu: () => void; onCreateGroup: () => void;
};

function PrivateHome(props: PrivateHomeProps) {
  const { section,profile,friends,incoming,outgoing,groupInvites,notice,songyuQuery,setSongyuQuery,searchBusy,searchResult,requestNote,setRequestNote,actionBusy,onSearch,onSendRequest,onRespondFriend,onRespondInvite,onStartDirect,onMenu,onCreateGroup } = props;
  return <div className="private-home"><header className="page-header"><button className="mobile-menu" onClick={onMenu}>☰</button><div><p className="eyebrow">SONGYU</p><h1>{section === "messages" ? "消息" : section === "contacts" ? "通讯录" : "我"}</h1></div>{section === "messages" && <button className="page-action" onClick={onCreateGroup}>＋ 发起群聊</button>}</header><div className="page-scroll">
    {notice && <p className="page-notice">{notice}</p>}
    {section === "messages" && <section className="welcome-card"><span className="avatar hero" style={{ background: avatarColor(profile.username) }}>{profile.username.slice(0,1)}</span><p className="eyebrow">欢迎回来</p><h2>{profile.username}</h2><code>{profile.songyu_id}</code><p>这里没有公共房间。添加好友后，你们才能开始一对一私聊或建立私密群聊。</p><div><button onClick={onCreateGroup}>发起群聊</button></div></section>}
    {section === "contacts" && <><section className="add-friend-card"><div><p className="eyebrow">ADD FRIEND</p><h2>通过松语号添加好友</h2><p>只支持完整松语号精确查找，不公开展示其他用户。</p></div><form onSubmit={onSearch}><input value={songyuQuery} onChange={(event) => setSongyuQuery(event.target.value.toUpperCase().replace(/\s/g,""))} placeholder="例如 SY8K2M4P7Q" maxLength={10} /><button disabled={searchBusy}>{searchBusy?"查找中…":"查找"}</button></form>{searchResult && <div className="search-result"><span className="avatar" style={{ background: avatarColor(searchResult.username) }}>{searchResult.username.slice(0,1)}</span><span><strong>{searchResult.username}</strong><small>{searchResult.songyu_id}</small></span>{searchResult.is_friend ? <button onClick={() => onStartDirect(searchResult)}>发消息</button> : searchResult.request_status ? <em>{searchResult.request_status === "outgoing" ? "申请已发送" : "对方申请了你"}</em> : <><input value={requestNote} onChange={(event) => setRequestNote(event.target.value)} maxLength={60} placeholder="验证消息（选填）" /><button onClick={onSendRequest} disabled={actionBusy===searchResult.id}>添加</button></>}</div>}</section>
      {(incoming.length>0 || groupInvites.length>0) && <section className="request-section"><div className="section-title"><h2>新的通知</h2><span>{incoming.length+groupInvites.length}</span></div>{incoming.map((request) => <article className="request-card" key={request.id}><span className="avatar" style={{ background: avatarColor(request.username) }}>{request.username.slice(0,1)}</span><div><strong>{request.username}</strong><small>{request.songyu_id} · {timeAgo(request.created_at)}</small><p>{request.note || "请求添加你为好友"}</p></div><div><button onClick={() => onRespondFriend(request.id,"accept")} disabled={actionBusy===request.id}>同意</button><button className="plain" onClick={() => onRespondFriend(request.id,"reject")}>拒绝</button></div></article>)}{groupInvites.map((invite) => <article className="request-card" key={invite.id}><span className="group-avatar">群</span><div><strong>{invite.name}</strong><small>{invite.inviter_name} 邀请你 · {timeAgo(invite.created_at)}</small><p>加入后只能看到加入之后的消息</p></div><div><button onClick={() => onRespondInvite(invite.id,"accept")} disabled={actionBusy===invite.id}>加入</button><button className="plain" onClick={() => onRespondInvite(invite.id,"reject")}>拒绝</button></div></article>)}</section>}
      <section className="friend-section"><div className="section-title"><h2>我的好友</h2><span>{friends.length}</span></div>{friends.length===0 ? <div className="empty-list">还没有好友，把你的松语号分享给认识的人吧。</div> : <div className="friend-cards">{friends.map((friend) => <button key={friend.id} onClick={() => onStartDirect(friend)}><span className="avatar" style={{ background: avatarColor(friend.username) }}>{friend.username.slice(0,1)}</span><span><strong>{friend.username}</strong><small>{friend.songyu_id}</small></span><i className={friend.online?"":"offline"} /><b>发消息</b></button>)}</div>}</section>
      {outgoing.length>0 && <section className="outgoing-section"><div className="section-title"><h2>等待对方确认</h2><span>{outgoing.length}</span></div>{outgoing.map((request) => <p key={request.id}><strong>{request.username}</strong><span>{request.songyu_id}</span><small>{timeAgo(request.created_at)}</small></p>)}</section>}</>}
    {section === "me" && <section className="profile-page"><div className="profile-cover"><span className="avatar hero" style={{ background: avatarColor(profile.username) }}>{profile.username.slice(0,1)}</span></div><h2>{profile.username}</h2><p>我的松语号</p><code>{profile.songyu_id}</code><div className="profile-rules"><article><span>♧</span><div><strong>好友制通讯录</strong><p>只有双方确认后，才能开始一对一聊天。</p></div></article><article><span>锁</span><div><strong>邀请制群聊</strong><p>新成员看不到加入前的消息和图片。</p></div></article><article><span>⌛</span><div><strong>12 小时自毁</strong><p>所有聊天内容到期后自动清理。</p></div></article></div></section>}
  </div></div>;
}
