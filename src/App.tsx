import { ClipboardEvent, FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

type Room = {
  id: string;
  name: string;
  description: string;
  symbol: string;
  tone: string;
  online: number;
};

type ChatMessage = {
  id: string;
  room_id?: string;
  conversation_id?: string;
  user_id: string;
  username: string;
  content: string;
  message_type?: "text" | "image";
  image_url?: string | null;
  created_at: string;
  expires_at?: string;
};

type Profile = { id: string; username: string };
type Member = Profile & { online: boolean };
type Conversation = {
  id: string;
  user_id: string;
  username: string;
  last_message: string;
  last_at: string;
  unread: number;
};

const CLIENT_VERSION = "2026.08.22-mobile-keyboard-fix";

function logClient(event: string, details: Record<string, unknown> = {}) {
  void fetch("/api/client-log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    keepalive: true,
    body: JSON.stringify({ event, version: CLIENT_VERSION, details }),
  }).catch(() => undefined);
}

const ROOMS: Room[] = [
  { id: "forest", name: "松林客厅", description: "随便聊聊，认识新朋友", symbol: "松", tone: "pine", online: 0 },
  { id: "coding", name: "代码茶馆", description: "灵感、Bug 和深夜咖啡", symbol: "码", tone: "amber", online: 0 },
  { id: "night", name: "晚风树洞", description: "把今天轻轻说给晚风听", symbol: "夜", tone: "blue", online: 0 },
  { id: "music", name: "耳机分你一半", description: "分享此刻正在听的歌", symbol: "音", tone: "rose", online: 0 },
];

function avatarColor(name: string) {
  const colors = ["#315b4b", "#b36b45", "#526b8e", "#8b5d6e", "#827044", "#536d63"];
  return colors[[...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % colors.length];
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
}

export default function Home() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [authMode, setAuthMode] = useState<"register" | "login">("register");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [rooms, setRooms] = useState<Room[]>(ROOMS);
  const [activeRoomId, setActiveRoomId] = useState("forest");
  const [viewMode, setViewMode] = useState<"room" | "direct">("room");
  const [activeConversation, setActiveConversation] = useState<Conversation | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [roomMembers, setRoomMembers] = useState<Profile[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sendBusy, setSendBusy] = useState(false);
  const [sendError, setSendError] = useState("");
  const [selectedImage, setSelectedImage] = useState<File | null>(null);
  const [selectedImageUrl, setSelectedImageUrl] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [lightboxUrl, setLightboxUrl] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [privateBusyId, setPrivateBusyId] = useState("");
  const messageScrollRef = useRef<HTMLDivElement>(null);
  const channelRef = useRef<EventSource | null>(null);
  const inboxRef = useRef<EventSource | null>(null);
  const inputLoggedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeRoom = rooms.find((room) => room.id === activeRoomId) || rooms[0];
  const totalUnread = conversations.reduce((total, item) => total + Number(item.unread || 0), 0);
  const chatTitle = viewMode === "direct" ? activeConversation?.username || "私信" : activeRoom.name;

  useEffect(() => {
    const viewport = window.visualViewport;
    let largestViewportHeight = Math.max(window.innerHeight, viewport?.height || 0);
    const syncViewportHeight = () => {
      const height = Math.round(viewport?.height || window.innerHeight);
      const offsetTop = Math.max(0, Math.round(viewport?.offsetTop || 0));
      const composerFocused = document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement;
      if (!composerFocused) largestViewportHeight = Math.max(largestViewportHeight, window.innerHeight, height);
      const keyboardOpen = composerFocused && height < largestViewportHeight - 120;
      document.documentElement.style.setProperty("--app-height", `${height}px`);
      document.documentElement.style.setProperty("--app-top", `${offsetTop}px`);
      document.documentElement.classList.toggle("keyboard-open", keyboardOpen);
    };
    syncViewportHeight();
    window.addEventListener("resize", syncViewportHeight);
    window.addEventListener("orientationchange", syncViewportHeight);
    viewport?.addEventListener("resize", syncViewportHeight);
    viewport?.addEventListener("scroll", syncViewportHeight);
    return () => {
      window.removeEventListener("resize", syncViewportHeight);
      window.removeEventListener("orientationchange", syncViewportHeight);
      viewport?.removeEventListener("resize", syncViewportHeight);
      viewport?.removeEventListener("scroll", syncViewportHeight);
      document.documentElement.style.removeProperty("--app-height");
      document.documentElement.style.removeProperty("--app-top");
      document.documentElement.classList.remove("keyboard-open");
    };
  }, []);

  async function refreshConversations() {
    const response = await fetch("/api/dm/conversations", { credentials: "same-origin" });
    if (!response.ok) return;
    const data = await response.json();
    const next = (data.conversations || []) as Conversation[];
    setConversations(next);
    setActiveConversation((current) => current ? next.find((item) => item.id === current.id) || current : current);
  }

  async function refreshMembers() {
    const response = await fetch("/api/users", { credentials: "same-origin" });
    if (!response.ok) return;
    const data = await response.json();
    setMembers(data.users || []);
  }

  useEffect(() => {
    logClient("app_loaded", { path: window.location.pathname });
    fetch("/api/me", { credentials: "same-origin" })
      .then(async (response) => {
        if (response.ok) setProfile((await response.json()).user);
      })
      .finally(() => setCheckingSession(false));
  }, []);

  useEffect(() => {
    if (!profile) return;
    void refreshConversations();
    void refreshMembers();
    const inbox = new EventSource("/api/inbox/events");
    inbox.addEventListener("conversations", () => void refreshConversations());
    inbox.addEventListener("open", () => logClient("inbox_open"));
    inbox.addEventListener("error", () => logClient("inbox_error", { readyState: inbox.readyState }));
    inboxRef.current = inbox;
    const refreshTimer = window.setInterval(() => {
      void refreshConversations();
      void refreshMembers();
    }, 60_000);
    return () => {
      window.clearInterval(refreshTimer);
      inbox.close();
      inboxRef.current = null;
    };
  }, [profile]);

  useEffect(() => {
    if (!profile) return;
    let cancelled = false;
    setMessages([]);
    setSendError("");

    async function connect() {
      if (viewMode === "direct") {
        if (!activeConversation) return;
        const response = await fetch(`/api/dm/messages?conversationId=${encodeURIComponent(activeConversation.id)}`, { credentials: "same-origin" });
        if (response.ok) {
          const data = await response.json();
          if (!cancelled) setMessages(data.messages || []);
          void refreshConversations();
        }
        if (cancelled) return;
        const events = new EventSource(`/api/dm/events?conversationId=${encodeURIComponent(activeConversation.id)}`);
        events.addEventListener("open", () => logClient("direct_realtime_open", { conversationId: activeConversation.id }));
        events.addEventListener("error", () => logClient("direct_realtime_error", { conversationId: activeConversation.id, readyState: events.readyState }));
        events.addEventListener("message", (event) => addIncoming(JSON.parse((event as MessageEvent).data)));
        events.addEventListener("expired", (event) => removeExpired(JSON.parse((event as MessageEvent).data)));
        channelRef.current = events;
        return;
      }

      const [roomResponse, messageResponse] = await Promise.all([
        fetch("/api/rooms", { credentials: "same-origin" }),
        fetch(`/api/messages?roomId=${encodeURIComponent(activeRoomId)}`, { credentials: "same-origin" }),
      ]);
      if (roomResponse.ok) {
        const data = await roomResponse.json();
        if (!cancelled && data.rooms?.length) setRooms(data.rooms);
      }
      if (messageResponse.ok) {
        const data = await messageResponse.json();
        if (!cancelled) setMessages(data.messages || []);
      }
      if (cancelled) return;
      const events = new EventSource(`/api/events?roomId=${encodeURIComponent(activeRoomId)}`);
      events.addEventListener("open", () => logClient("realtime_open", { roomId: activeRoomId }));
      events.addEventListener("error", () => logClient("realtime_error", { roomId: activeRoomId, readyState: events.readyState }));
      events.addEventListener("message", (event) => addIncoming(JSON.parse((event as MessageEvent).data)));
      events.addEventListener("expired", (event) => removeExpired(JSON.parse((event as MessageEvent).data)));
      events.addEventListener("presence", (event) => {
        const data = JSON.parse((event as MessageEvent).data) as { users: Profile[]; count: number };
        setRoomMembers(data.users || []);
        setRooms((current) => current.map((room) => room.id === activeRoomId ? { ...room, online: data.count } : room));
        setMembers((current) => current.map((member) => ({ ...member, online: member.online || Boolean(data.users?.some((item) => item.id === member.id)) })));
      });
      channelRef.current = events;
    }

    function addIncoming(incoming: ChatMessage) {
      setMessages((current) => current.some((item) => item.id === incoming.id) ? current : [...current, incoming]);
      if (viewMode === "direct") void refreshConversations();
    }

    function removeExpired(data: { ids?: string[] }) {
      const ids = new Set(data.ids || []);
      setMessages((current) => current.filter((item) => !ids.has(item.id)));
      if (viewMode === "direct") void refreshConversations();
    }

    void connect();
    return () => {
      cancelled = true;
      channelRef.current?.close();
      channelRef.current = null;
    };
  }, [activeConversation?.id, activeRoomId, profile, viewMode]);

  useEffect(() => {
    const scroller = messageScrollRef.current;
    if (!scroller) return;
    const frame = window.requestAnimationFrame(() => {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [messages]);

  useEffect(() => () => {
    if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
  }, [selectedImageUrl]);

  async function handleAuth(event: FormEvent) {
    event.preventDefault();
    setAuthMessage("");
    if (username.trim().length < 2 || password.length < 6) return setAuthMessage("昵称至少 2 个字，密码至少 6 位哦");
    setAuthBusy(true);
    try {
      const response = await fetch(`/api/${authMode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = await response.json();
      if (!response.ok) setAuthMessage(data.error || "暂时无法进入，请稍后再试");
      else setProfile(data.user);
    } catch {
      setAuthMessage("暂时连接不到松林，请稍后再试");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSignOut() {
    await fetch("/api/logout", { method: "POST", credentials: "same-origin" });
    channelRef.current?.close();
    inboxRef.current?.close();
    setProfile(null);
    setMessages([]);
    setConversations([]);
    setMembers([]);
  }

  function openRoom(roomId: string) {
    setViewMode("room");
    setActiveRoomId(roomId);
    setActiveConversation(null);
    setSidebarOpen(false);
    clearSelectedImage();
  }

  function openConversation(conversation: Conversation) {
    setViewMode("direct");
    setActiveConversation(conversation);
    setConversations((current) => current.map((item) => item.id === conversation.id ? { ...item, unread: 0 } : item));
    setSidebarOpen(false);
    setShowPeople(false);
    clearSelectedImage();
  }

  function openPeoplePanel() {
    setSidebarOpen(false);
    setShowPeople(true);
  }

  async function startPrivateChat(member: Member) {
    if (privateBusyId) return;
    setPrivateBusyId(member.id);
    try {
      const response = await fetch("/api/dm/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ recipientId: member.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "暂时无法发起私聊");
      const conversation = data.conversation as Conversation;
      setConversations((current) => {
        const existing = current.find((item) => item.id === conversation.id);
        return existing ? current : [conversation, ...current];
      });
      openConversation(conversation);
      void refreshConversations();
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "暂时无法发起私聊");
    } finally {
      setPrivateBusyId("");
    }
  }

  async function sendMessage() {
    const content = draft.trim();
    const image = selectedImage;
    const direct = viewMode === "direct";
    const contextId = direct ? activeConversation?.id : activeRoomId;
    logClient("send_function_entered", { mode: viewMode, contextId, draftLength: content.length, hasImage: Boolean(image), hasProfile: Boolean(profile), sendBusy });
    if ((!content && !image) || !profile || sendBusy || !contextId) {
      setSendError(!content && !image ? "请先写点什么或选择一张图片" : !profile ? "登录状态已失效，请重新登录" : !contextId ? "请先选择聊天对象" : "上一条消息还在发送中");
      return;
    }
    setSendError("");
    setSendBusy(true);
    setUploadProgress(image ? 1 : 0);
    let uploadedImageUrl: string | null = null;
    let optimistic: ChatMessage | null = null;
    try {
      if (image) uploadedImageUrl = await uploadImage(image);
      optimistic = {
        id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        ...(direct ? { conversation_id: contextId } : { room_id: contextId }),
        user_id: profile.id,
        username: profile.username,
        content,
        message_type: uploadedImageUrl ? "image" : "text",
        image_url: uploadedImageUrl,
        created_at: new Date().toISOString(),
      };
      setMessages((current) => [...current, optimistic!]);
      const response = await fetch(direct ? "/api/dm/messages" : "/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(direct
          ? { conversationId: contextId, content, imageUrl: uploadedImageUrl }
          : { roomId: contextId, content, imageUrl: uploadedImageUrl }),
      });
      const data = await response.json();
      logClient("message_response", { mode: viewMode, status: response.status, ok: response.ok });
      if (!response.ok) throw new Error(data.error || "消息发送失败");
      const saved = data.message as ChatMessage;
      setMessages((current) => {
        const withoutPending = current.filter((item) => item.id !== optimistic?.id);
        return withoutPending.some((item) => item.id === saved.id) ? withoutPending : [...withoutPending, saved];
      });
      setDraft("");
      clearSelectedImage();
      if (direct) void refreshConversations();
    } catch (error) {
      logClient("message_request_failed", { mode: viewMode, error: error instanceof Error ? error.message : "unknown" });
      if (optimistic) setMessages((current) => current.filter((item) => item.id !== optimistic?.id));
      setSendError(error instanceof Error ? error.message : "消息发送失败，请稍后重试");
    } finally {
      setUploadProgress(0);
      setSendBusy(false);
    }
  }

  function uploadImage(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", "/api/images");
      request.withCredentials = true;
      request.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) setUploadProgress(Math.max(1, Math.round((event.loaded / event.total) * 100)));
      };
      request.onerror = () => reject(new Error("图片上传失败，请检查网络后重试"));
      request.onload = () => {
        try {
          const data = JSON.parse(request.responseText || "{}");
          if (request.status < 200 || request.status >= 300) reject(new Error(data.error || "图片上传失败"));
          else resolve(data.imageUrl);
        } catch {
          reject(new Error("图片上传响应异常"));
        }
      };
      request.send(file);
    });
  }

  function chooseImage(file?: File) {
    if (!file) return;
    const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!allowed.includes(file.type)) return setSendError("只支持 JPEG、PNG、WebP 和 GIF 图片");
    if (file.size > 2 * 1024 * 1024) return setSendError("图片不能超过 2MB 哦");
    if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
    setSelectedImage(file);
    setSelectedImageUrl(URL.createObjectURL(file));
    setSendError("");
    logClient("image_selected", { type: file.type, size: file.size });
  }

  function clearSelectedImage() {
    if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
    setSelectedImage(null);
    setSelectedImageUrl("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleComposerPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const image = [...event.clipboardData.files].find((file) => file.type.startsWith("image/"));
    if (image) {
      event.preventDefault();
      chooseImage(image);
    }
  }

  function handleDraftKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendMessage();
    }
  }

  function handleSendSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void sendMessage();
  }

  function handleDraftChange(value: string) {
    setDraft(value.slice(0, 500));
    setSendError("");
    if (!inputLoggedRef.current && value.length > 0) {
      inputLoggedRef.current = true;
      logClient("composer_input_started", { mode: viewMode, contextId: viewMode === "direct" ? activeConversation?.id : activeRoomId });
    }
  }

  const people = useMemo(() => {
    const present = new Set(roomMembers.map((item) => item.id));
    return [...members].map((member) => ({ ...member, online: member.online || present.has(member.id) }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.username.localeCompare(b.username, "zh-CN"));
  }, [members, roomMembers]);

  if (checkingSession) return <main className="loading-screen"><div className="brand-mark">松</div><p>正在走进松林…</p></main>;

  if (!profile) {
    return (
      <main className="auth-page">
        <section className="auth-story">
          <div className="story-orb orb-one" /><div className="story-orb orb-two" />
          <div className="story-content">
            <div className="story-brand"><span className="brand-mark">松</span><span>松语</span></div>
            <p className="eyebrow">SONGYU · REALTIME CHAT</p>
            <h1>在一片安静的松林里，<br />遇见此刻同频的人。</h1>
            <p className="story-copy">选择一间喜欢的房间，或给一个人写封私信。所有聊天都会在 12 小时后悄悄消失。</p>
            <div className="story-room-preview"><span className="preview-avatars"><i>青</i><i>岛</i><i>眠</i></span><span><strong>此刻在线</strong> · 轻松聊聊</span></div>
          </div>
          <p className="story-quote">“愿每一句认真说出的话，都能被温柔接住。”</p>
        </section>
        <section className="auth-panel">
          <div className="auth-box">
            <div className="mobile-brand"><span className="brand-mark">松</span><span>松语</span></div>
            <p className="eyebrow">欢迎来到松语</p>
            <h2>{authMode === "register" ? "创建你的松林名片" : "欢迎回来"}</h2>
            <p className="auth-intro">简单几步，就可以加入正在发生的聊天。</p>
            <div className="auth-tabs" role="tablist">
              <button type="button" className={authMode === "register" ? "active" : ""} onClick={() => { setAuthMode("register"); setAuthMessage(""); }}>注册</button>
              <button type="button" className={authMode === "login" ? "active" : ""} onClick={() => { setAuthMode("login"); setAuthMessage(""); }}>登录</button>
            </div>
            <form onSubmit={handleAuth} className="auth-form">
              <label>你的昵称<div className="input-wrap"><span>@</span><input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="例如：山间来信" maxLength={18} autoFocus /></div></label>
              <label>密码<div className="input-wrap"><span>·</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="至少 6 位" minLength={6} maxLength={72} /></div></label>
              {authMessage && <p className="form-message">{authMessage}</p>}
              <button className="primary-button" disabled={authBusy}>{authBusy ? "请稍等…" : authMode === "register" ? "进入松林" : "继续聊天"}<span>→</span></button>
            </form>
            <p className="privacy-note">消息发送 12 小时后自动销毁；请仍然避免发送敏感信息。</p>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="chat-shell">
      <aside className={`room-sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-brand"><span className="brand-mark small">松</span><div><strong>松语</strong><small>SONGYU</small></div><button className="mobile-close" onClick={() => setSidebarOpen(false)} aria-label="关闭聊天列表">×</button></div>
        <div className="sidebar-scroll">
          <div className="sidebar-heading"><span>聊天房间</span><small>公开</small></div>
          <nav className="room-list" aria-label="聊天房间">
            {rooms.map((room) => (
              <button key={room.id} className={`room-item ${viewMode === "room" && room.id === activeRoomId ? "active" : ""}`} onClick={() => openRoom(room.id)}>
                <span className={`room-symbol ${room.tone}`}>{room.symbol}</span>
                <span className="room-info"><strong>{room.name}</strong><small>{room.description}</small></span>
                <span className="room-online"><i />{room.online}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-heading private-heading"><span>我的私信</span><button type="button" onClick={openPeoplePanel} title="发起私聊">＋</button></div>
          <nav className="dm-list" aria-label="私信列表">
            {conversations.length === 0 && <button type="button" className="dm-empty" onClick={openPeoplePanel}>还没有私信，去和某个人打个招呼吧</button>}
            {conversations.map((conversation) => (
              <button key={conversation.id} className={`dm-item ${viewMode === "direct" && activeConversation?.id === conversation.id ? "active" : ""}`} onClick={() => openConversation(conversation)}>
                <span className="avatar" style={{ background: avatarColor(conversation.username) }}>{conversation.username.slice(0, 1)}</span>
                <span className="room-info"><strong>{conversation.username}</strong><small>{conversation.last_message}</small></span>
                {conversation.unread > 0 && <span className="unread-badge">{conversation.unread > 99 ? "99+" : conversation.unread}</span>}
              </button>
            ))}
          </nav>
        </div>
        <div className="retention-note"><span>⌛</span><div><strong>阅后会消失</strong><p>消息发送 12 小时后销毁，每 10 分钟清理一次。</p></div></div>
        <div className="my-profile">
          <span className="avatar" style={{ background: avatarColor(profile.username) }}>{profile.username.slice(0, 1)}</span>
          <span><strong>{profile.username}</strong><small><i /> 在线</small></span>
          <button onClick={handleSignOut} title="退出登录">↗</button>
        </div>
      </aside>

      {sidebarOpen && <button className="mobile-overlay" onClick={() => setSidebarOpen(false)} aria-label="关闭菜单" />}

      <section className="conversation">
        <header className="chat-header">
          <button className="mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="打开聊天列表">☰{totalUnread > 0 && <i />}</button>
          {viewMode === "direct" && activeConversation
            ? <span className="avatar header-avatar" style={{ background: avatarColor(activeConversation.username) }}>{activeConversation.username.slice(0, 1)}</span>
            : <span className={`room-symbol ${activeRoom.tone}`}>{activeRoom.symbol}</span>}
          <div className="header-copy">
            <h1>{chatTitle}</h1>
            {viewMode === "direct"
              ? <p><span className={`live-dot ${members.find((item) => item.id === activeConversation?.user_id)?.online ? "" : "offline"}`} /> 仅你们两人可见 · 12 小时后销毁</p>
              : <p><span className="live-dot" /> {activeRoom.online} 人在线 · {activeRoom.description}</p>}
          </div>
          <span className="retention-pill">12h 自毁</span>
          <button className="people-toggle" onClick={() => setShowPeople((value) => !value)}>找人私聊 <span>{totalUnread ? `· ${totalUnread} 未读` : ""}</span></button>
        </header>

        <div className="message-scroll" ref={messageScrollRef}>
          <div className="date-divider"><span>最近 12 小时</span></div>
          <div className="system-line"><span>✦</span> {viewMode === "direct" ? `这是你和「${activeConversation?.username || "对方"}」的私密对话` : `欢迎来到「${activeRoom.name}」`} · 消息到期后自动消失</div>
          {messages.length === 0 && <div className="empty-chat"><span>{viewMode === "direct" ? "✉" : "🌲"}</span><strong>{viewMode === "direct" ? "说声你好，开启这段私聊" : "这里暂时很安静"}</strong><small>发送的文字和图片会保留 12 小时</small></div>}
          {messages.map((message, index) => {
            const mine = message.user_id === profile.id;
            const grouped = index > 0 && messages[index - 1].user_id === message.user_id && new Date(message.created_at).getTime() - new Date(messages[index - 1].created_at).getTime() < 5 * 60_000;
            return (
              <article key={message.id} className={`message-row ${mine ? "mine" : ""} ${grouped ? "grouped" : ""}`}>
                {!mine && !grouped && <span className="avatar message-avatar" style={{ background: avatarColor(message.username) }}>{message.username.slice(0, 1)}</span>}
                <div className="message-body">
                  {!grouped && <div className="message-meta"><strong>{mine ? "我" : message.username}</strong><time>{formatTime(message.created_at)}</time></div>}
                  {message.image_url && <button className={`image-message ${message.id.startsWith("pending-") ? "pending" : ""}`} onClick={() => setLightboxUrl(message.image_url || "")} aria-label="查看大图"><img src={message.image_url} alt={`${message.username} 发送的图片`} loading="lazy" /></button>}
                  {message.content && <p className={`${message.image_url ? "image-caption" : ""} ${message.id.startsWith("pending-") ? "pending" : ""}`}>{message.content}</p>}
                </div>
              </article>
            );
          })}
        </div>

        <div className="composer-wrap">
          <form className="composer" onSubmit={handleSendSubmit}>
            {selectedImageUrl && <div className="selected-image"><img src={selectedImageUrl} alt="待发送图片预览" /><div><strong>{selectedImage?.name}</strong><small>{selectedImage ? `${(selectedImage.size / 1024 / 1024).toFixed(2)}MB` : ""}{sendBusy && uploadProgress ? ` · 上传 ${uploadProgress}%` : ""}</small></div><button type="button" onClick={clearSelectedImage} disabled={sendBusy} aria-label="移除图片">×</button></div>}
            <textarea value={draft} onChange={(event) => handleDraftChange(event.target.value)} onKeyDown={handleDraftKeyDown} onPaste={handleComposerPaste} placeholder={selectedImage ? "可以给图片加一句话…" : viewMode === "direct" ? `私信给「${activeConversation?.username || "对方"}」…` : `说点什么给「${activeRoom.name}」吧…`} rows={1} />
            <div className="composer-actions">
              <div className="composer-tools">
                <input ref={fileInputRef} className="file-input" type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={(event) => chooseImage(event.target.files?.[0])} />
                <button type="button" className="attachment-button" onClick={() => fileInputRef.current?.click()} disabled={sendBusy} aria-label="选择图片">▧ <span>图片</span></button>
                <span className={sendError ? "send-error" : ""}>{sendError || `${draft.length}/500 · 单图最大 2MB · 12h 自毁`}</span>
              </div>
              <button className="send-button" type="submit" aria-disabled={(!draft.trim() && !selectedImage) || sendBusy} onPointerDown={() => logClient("send_button_pointer", { mode: viewMode, draftLength: draft.trim().length, hasImage: Boolean(selectedImage), sendBusy })} aria-label="发送消息">{sendBusy ? "…" : "↑"}</button>
            </div>
          </form>
        </div>
      </section>

      <aside className={`people-panel ${showPeople ? "show" : ""}`}>
        <div className="people-header"><div><span>找人私聊</span><small>{people.length} 位用户</small></div><button onClick={() => setShowPeople(false)} aria-label="关闭用户列表">×</button></div>
        <p className="people-intro">选择一位用户，开始仅你们两人可见的对话。</p>
        <div className="people-list">
          {people.length === 0 && <p className="no-people">暂时还没有其他用户</p>}
          {people.map((member) => <button type="button" className="person" key={member.id} onClick={() => void startPrivateChat(member)} disabled={privateBusyId === member.id}><span className="avatar" style={{ background: avatarColor(member.username) }}>{member.username.slice(0, 1)}</span><span><strong>{member.username}</strong><small>{member.online ? "当前在线" : "暂时离线，也可以留言"}</small></span><i className={member.online ? "" : "offline"} /><b>{privateBusyId === member.id ? "…" : "私聊"}</b></button>)}
        </div>
        <div className="room-card private-card"><span>⌛</span><h3>12 小时后自动销毁</h3><p>私聊与公共消息都采用同样的清理规则。</p><div><span>每 10 分钟扫描</span><span>图片同步删除</span></div></div>
      </aside>

      {lightboxUrl && <div className="image-lightbox" role="dialog" aria-modal="true" aria-label="图片预览" onClick={() => setLightboxUrl("")}><button onClick={() => setLightboxUrl("")} aria-label="关闭图片预览">×</button><img src={lightboxUrl} alt="聊天图片大图" onClick={(event) => event.stopPropagation()} /></div>}
    </main>
  );
}
