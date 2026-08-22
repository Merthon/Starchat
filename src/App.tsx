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
  room_id: string;
  user_id: string;
  username: string;
  content: string;
  message_type?: "text" | "image";
  image_url?: string | null;
  created_at: string;
};

type Profile = { id: string; username: string };
const CLIENT_VERSION = "2026.08.22-hotfix2";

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
  { id: "forest", name: "松林客厅", description: "随便聊聊，认识新朋友", symbol: "松", tone: "pine", online: 28 },
  { id: "coding", name: "代码茶馆", description: "灵感、Bug 和深夜咖啡", symbol: "码", tone: "amber", online: 16 },
  { id: "night", name: "晚风树洞", description: "把今天轻轻说给晚风听", symbol: "夜", tone: "blue", online: 9 },
  { id: "music", name: "耳机分你一半", description: "分享此刻正在听的歌", symbol: "音", tone: "rose", online: 12 },
];

const DEMO_MESSAGES: Record<string, ChatMessage[]> = {
  forest: [
    { id: "d1", room_id: "forest", user_id: "u1", username: "青禾", content: "傍晚好呀，今天的云特别好看。", created_at: new Date(Date.now() - 36 * 60_000).toISOString() },
    { id: "d2", room_id: "forest", user_id: "u2", username: "小岛", content: "我也看到了，像一整片慢慢融化的橘子糖。", created_at: new Date(Date.now() - 31 * 60_000).toISOString() },
    { id: "d3", room_id: "forest", user_id: "u3", username: "山眠", content: "刚下班，来松林里坐一会儿 🌲", created_at: new Date(Date.now() - 8 * 60_000).toISOString() },
  ],
  coding: [
    { id: "c1", room_id: "coding", user_id: "u4", username: "北桥", content: "终于把那个重连问题修好了，今晚可以早点睡。", created_at: new Date(Date.now() - 20 * 60_000).toISOString() },
    { id: "c2", room_id: "coding", user_id: "u5", username: "栗子", content: "记得先写测试，不然 Bug 明天还会来敲门 😆", created_at: new Date(Date.now() - 17 * 60_000).toISOString() },
  ],
  night: [
    { id: "n1", room_id: "night", user_id: "u6", username: "晚星", content: "如果今天有点累，就允许自己慢一点。", created_at: new Date(Date.now() - 22 * 60_000).toISOString() },
  ],
  music: [
    { id: "m1", room_id: "music", user_id: "u7", username: "木棉", content: "此刻适合一首轻轻的爵士乐。", created_at: new Date(Date.now() - 15 * 60_000).toISOString() },
  ],
};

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
  const [messages, setMessages] = useState<ChatMessage[]>(DEMO_MESSAGES.forest);
  const [draft, setDraft] = useState("");
  const [sendBusy, setSendBusy] = useState(false);
  const [sendError, setSendError] = useState("");
  const [selectedImage, setSelectedImage] = useState<File | null>(null);
  const [selectedImageUrl, setSelectedImageUrl] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [lightboxUrl, setLightboxUrl] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [onlineNames, setOnlineNames] = useState<string[]>(["青禾", "小岛", "山眠", "北桥", "晚星"]);
  const messageEndRef = useRef<HTMLDivElement>(null);
  const channelRef = useRef<EventSource | null>(null);
  const inputLoggedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeRoom = rooms.find((room) => room.id === activeRoomId) || rooms[0];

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
    let cancelled = false;

    async function connectRoom() {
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

      const events = new EventSource(`/api/events?roomId=${encodeURIComponent(activeRoomId)}`);
      events.addEventListener("open", () => logClient("realtime_open", { roomId: activeRoomId }));
      events.addEventListener("error", () => logClient("realtime_error", { roomId: activeRoomId, readyState: events.readyState }));
      events.addEventListener("message", (event) => {
        const incoming = JSON.parse((event as MessageEvent).data) as ChatMessage;
        setMessages((current) => current.some((item) => item.id === incoming.id)
          ? current.map((item) => item.id.startsWith("pending-") && item.content === incoming.content ? incoming : item)
          : [...current, incoming]);
      });
      events.addEventListener("presence", (event) => {
        const data = JSON.parse((event as MessageEvent).data) as { names: string[]; count: number };
        setOnlineNames(data.names);
        setRooms((current) => current.map((room) => room.id === activeRoomId ? { ...room, online: data.count } : room));
      });
      channelRef.current = events;
    }

    connectRoom();
    return () => {
      cancelled = true;
      channelRef.current?.close();
      channelRef.current = null;
    };
  }, [activeRoomId, profile]);

  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    return () => {
      if (selectedImageUrl) URL.revokeObjectURL(selectedImageUrl);
    };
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
    setProfile(null);
  }

  async function sendMessage() {
    const content = draft.trim();
    const image = selectedImage;
    logClient("send_function_entered", { roomId: activeRoomId, draftLength: content.length, hasImage: Boolean(image), hasProfile: Boolean(profile), sendBusy });
    if ((!content && !image) || !profile || sendBusy) {
      setSendError(!content && !image ? "请先写点什么或选择一张图片" : !profile ? "登录状态已失效，请重新登录" : "上一条消息还在发送中");
      logClient("send_blocked", { empty: !content && !image, hasProfile: Boolean(profile), sendBusy });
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
        room_id: activeRoomId,
        user_id: profile.id,
        username: profile.username,
        content,
        message_type: uploadedImageUrl ? "image" : "text",
        image_url: uploadedImageUrl,
        created_at: new Date().toISOString(),
      };
      setMessages((current) => [...current, optimistic!]);
      logClient("message_request_started", { roomId: activeRoomId, length: content.length, hasImage: Boolean(uploadedImageUrl) });
      const response = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ roomId: activeRoomId, content, imageUrl: uploadedImageUrl }),
      });
      const data = await response.json();
      logClient("message_response", { status: response.status, ok: response.ok });
      if (!response.ok) throw new Error(data.error || "消息发送失败");
      const saved = data.message as ChatMessage;
      setMessages((current) => {
        const withoutPending = current.filter((item) => item.id !== optimistic?.id);
        return withoutPending.some((item) => item.id === saved.id) ? withoutPending : [...withoutPending, saved];
      });
      setDraft("");
      clearSelectedImage();
    } catch (error) {
      logClient("message_request_failed", { error: error instanceof Error ? error.message : "unknown" });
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
      logClient("composer_enter", { draftLength: draft.trim().length });
      sendMessage();
    }
  }

  function handleSendSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    logClient("composer_submit", { draftLength: draft.trim().length, hasImage: Boolean(selectedImage), sendBusy });
    sendMessage();
  }

  function handleDraftChange(value: string) {
    setDraft(value.slice(0, 500));
    setSendError("");
    if (!inputLoggedRef.current && value.length > 0) {
      inputLoggedRef.current = true;
      logClient("composer_input_started", { roomId: activeRoomId });
    }
  }

  const memberCards = useMemo(() => [...new Set([profile?.username, ...onlineNames].filter(Boolean) as string[])], [onlineNames, profile]);

  if (checkingSession) {
    return <main className="loading-screen"><div className="brand-mark">松</div><p>正在走进松林…</p></main>;
  }

  if (!profile) {
    return (
      <main className="auth-page">
        <section className="auth-story">
          <div className="story-orb orb-one" />
          <div className="story-orb orb-two" />
          <div className="story-content">
            <div className="story-brand"><span className="brand-mark">松</span><span>松语</span></div>
            <p className="eyebrow">SONGYU · REALTIME CHAT</p>
            <h1>在一片安静的松林里，<br />遇见此刻同频的人。</h1>
            <p className="story-copy">选择一间喜欢的房间，把生活里的小事、灵感和晚风，轻轻说给大家听。</p>
            <div className="story-room-preview">
              <span className="preview-avatars"><i>青</i><i>岛</i><i>眠</i></span>
              <span><strong>65 人</strong>正在松林里聊天</span>
            </div>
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
            <p className="privacy-note">继续即表示你愿意友善交流，并遵守松语社区约定。</p>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="chat-shell">
      <aside className={`room-sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-brand"><span className="brand-mark small">松</span><div><strong>松语</strong><small>SONGYU</small></div><button className="mobile-close" onClick={() => setSidebarOpen(false)} aria-label="关闭房间列表">×</button></div>
        <div className="sidebar-heading"><span>聊天房间</span><button title="暂未开放创建房间">＋</button></div>
        <nav className="room-list" aria-label="聊天房间">
          {rooms.map((room) => (
            <button key={room.id} className={`room-item ${room.id === activeRoomId ? "active" : ""}`} onClick={() => { setActiveRoomId(room.id); setSidebarOpen(false); }}>
              <span className={`room-symbol ${room.tone}`}>{room.symbol}</span>
              <span className="room-info"><strong>{room.name}</strong><small>{room.description}</small></span>
              <span className="room-online"><i />{room.online}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-note"><span>✦</span><div><strong>友善聊天小提示</strong><p>尊重彼此，不泄露隐私，让每句话都有温度。</p></div></div>
        <div className="my-profile">
          <span className="avatar" style={{ background: avatarColor(profile.username) }}>{profile.username.slice(0, 1)}</span>
          <span><strong>{profile.username}</strong><small><i /> 在线</small></span>
          <button onClick={handleSignOut} title="退出登录">↗</button>
        </div>
      </aside>

      {sidebarOpen && <button className="mobile-overlay" onClick={() => setSidebarOpen(false)} aria-label="关闭菜单" />}

      <section className="conversation">
        <header className="chat-header">
          <button className="mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="打开房间列表">☰</button>
          <span className={`room-symbol ${activeRoom.tone}`}>{activeRoom.symbol}</span>
          <div className="header-copy"><h1>{activeRoom.name}</h1><p><span className="live-dot" /> {activeRoom.online || onlineNames.length} 人在线 · {activeRoom.description}</p></div>
          <button className="people-toggle" onClick={() => setShowPeople((value) => !value)}>成员 <span>{memberCards.length}</span></button>
        </header>

        <div className="message-scroll">
          <div className="date-divider"><span>今天</span></div>
          <div className="system-line"><span>✦</span> 欢迎来到「{activeRoom.name}」，愿你在这里聊得开心</div>
          {messages.map((message, index) => {
            const mine = message.user_id === profile.id;
            const grouped = index > 0 && messages[index - 1].user_id === message.user_id && new Date(message.created_at).getTime() - new Date(messages[index - 1].created_at).getTime() < 5 * 60_000;
            return (
              <article key={message.id} className={`message-row ${mine ? "mine" : ""} ${grouped ? "grouped" : ""}`}>
                {!mine && !grouped && <span className="avatar message-avatar" style={{ background: avatarColor(message.username) }}>{message.username.slice(0, 1)}</span>}
                <div className="message-body">
                  {!grouped && <div className="message-meta"><strong>{mine ? "我" : message.username}</strong><time>{formatTime(message.created_at)}</time></div>}
                  {message.image_url && (
                    <button className={`image-message ${message.id.startsWith("pending-") ? "pending" : ""}`} onClick={() => setLightboxUrl(message.image_url || "")} aria-label="查看大图">
                      <img src={message.image_url} alt={`${message.username} 发送的图片`} loading="lazy" />
                    </button>
                  )}
                  {message.content && <p className={`${message.image_url ? "image-caption" : ""} ${message.id.startsWith("pending-") ? "pending" : ""}`}>{message.content}</p>}
                </div>
              </article>
            );
          })}
          <div ref={messageEndRef} />
        </div>

        <div className="composer-wrap">
          <form className="composer" onSubmit={handleSendSubmit}>
            {selectedImageUrl && (
              <div className="selected-image">
                <img src={selectedImageUrl} alt="待发送图片预览" />
                <div><strong>{selectedImage?.name}</strong><small>{selectedImage ? `${(selectedImage.size / 1024 / 1024).toFixed(2)}MB` : ""}{sendBusy && uploadProgress ? ` · 上传 ${uploadProgress}%` : ""}</small></div>
                <button type="button" onClick={clearSelectedImage} disabled={sendBusy} aria-label="移除图片">×</button>
              </div>
            )}
            <textarea value={draft} onChange={(event) => handleDraftChange(event.target.value)} onKeyDown={handleDraftKeyDown} onPaste={handleComposerPaste} placeholder={selectedImage ? "可以给图片加一句话…" : `说点什么给「${activeRoom.name}」吧…`} rows={1} />
            <div className="composer-actions">
              <div className="composer-tools">
                <input ref={fileInputRef} className="file-input" type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={(event) => chooseImage(event.target.files?.[0])} />
                <button type="button" className="attachment-button" onClick={() => fileInputRef.current?.click()} disabled={sendBusy} aria-label="选择图片">▧ <span>图片</span></button>
                <span className={sendError ? "send-error" : ""}>{sendError || `${draft.length}/500 · 单图最大 2MB`}</span>
              </div>
              <button className="send-button" type="submit" aria-disabled={(!draft.trim() && !selectedImage) || sendBusy} onPointerDown={() => logClient("send_button_pointer", { draftLength: draft.trim().length, hasImage: Boolean(selectedImage), sendBusy })} aria-label="发送消息">{sendBusy ? "…" : "↑"}</button>
            </div>
          </form>
        </div>
      </section>

      <aside className={`people-panel ${showPeople ? "show" : ""}`}>
        <div className="people-header"><div><span>在线成员</span><small>{memberCards.length} 人</small></div><button onClick={() => setShowPeople(false)} aria-label="关闭成员列表">×</button></div>
        <div className="people-list">
          {memberCards.map((name, index) => <div className="person" key={name}><span className="avatar" style={{ background: avatarColor(name) }}>{name.slice(0, 1)}</span><span><strong>{name}{name === profile.username ? "（我）" : ""}</strong><small>{index === 0 ? "刚刚还在说话" : index < 3 ? "正在房间里" : "安静听大家聊天"}</small></span><i /></div>)}
        </div>
        <div className="room-card"><span className={`room-symbol ${activeRoom.tone}`}>{activeRoom.symbol}</span><h3>{activeRoom.name}</h3><p>{activeRoom.description}</p><div><span>创建于 2026 年</span><span>公共房间</span></div></div>
      </aside>

      {lightboxUrl && (
        <div className="image-lightbox" role="dialog" aria-modal="true" aria-label="图片预览" onClick={() => setLightboxUrl("")}>
          <button onClick={() => setLightboxUrl("")} aria-label="关闭图片预览">×</button>
          <img src={lightboxUrl} alt="聊天图片大图" onClick={(event) => event.stopPropagation()} />
        </div>
      )}
    </main>
  );
}
