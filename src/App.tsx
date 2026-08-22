import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { createClient, type RealtimeChannel, type SupabaseClient, type User } from "@supabase/supabase-js";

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
  created_at: string;
};

type Profile = { id: string; username: string; email?: string };

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const hasSupabase = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const supabase: SupabaseClient | null = hasSupabase
  ? createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!)
  : null;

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

function profileFromUser(user: User): Profile {
  const fallback = user.email?.split("@")[0] || "松语朋友";
  return { id: user.id, username: user.user_metadata?.username || fallback, email: user.email };
}

export default function Home() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [authMode, setAuthMode] = useState<"register" | "login">("register");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authMessage, setAuthMessage] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [rooms, setRooms] = useState<Room[]>(ROOMS);
  const [activeRoomId, setActiveRoomId] = useState("forest");
  const [messages, setMessages] = useState<ChatMessage[]>(DEMO_MESSAGES.forest);
  const [draft, setDraft] = useState("");
  const [sendBusy, setSendBusy] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [onlineNames, setOnlineNames] = useState<string[]>(["青禾", "小岛", "山眠", "北桥", "晚星"]);
  const messageEndRef = useRef<HTMLDivElement>(null);
  const channelRef = useRef<RealtimeChannel | BroadcastChannel | null>(null);

  const activeRoom = rooms.find((room) => room.id === activeRoomId) || rooms[0];

  useEffect(() => {
    if (!supabase) {
      const saved = sessionStorage.getItem("songyu-demo-profile");
      queueMicrotask(() => {
        if (saved) setProfile(JSON.parse(saved));
        setCheckingSession(false);
      });
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user) setProfile(profileFromUser(data.session.user));
      setCheckingSession(false);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setProfile(session?.user ? profileFromUser(session.user) : null);
      setCheckingSession(false);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!profile) return;
    const currentProfile = profile;
    let cancelled = false;

    async function connectRoom() {
      if (supabase) {
        const { data: roomData } = await supabase.from("rooms").select("id,name,description,symbol,tone").order("created_at");
        if (!cancelled && roomData?.length) {
          setRooms(roomData.map((room) => ({ ...room, online: 1 })));
        }
        const { data, error } = await supabase
          .from("messages")
          .select("id,room_id,user_id,username,content,created_at")
          .eq("room_id", activeRoomId)
          .order("created_at", { ascending: true })
          .limit(100);
        if (!cancelled && !error) setMessages(data || []);

        const channel = supabase.channel(`room:${activeRoomId}`, { config: { presence: { key: currentProfile.id } } });
        channel
          .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `room_id=eq.${activeRoomId}` }, (payload) => {
            const incoming = payload.new as ChatMessage;
            setMessages((current) => current.some((item) => item.id === incoming.id) ? current : [...current, incoming]);
          })
          .on("presence", { event: "sync" }, () => {
            const state = channel.presenceState<{ username: string }>();
            const names = Object.values(state).flat().map((item) => item.username).filter(Boolean);
            setOnlineNames([...new Set(names)]);
            setRooms((current) => current.map((room) => room.id === activeRoomId ? { ...room, online: names.length } : room));
          })
          .subscribe(async (status) => {
            if (status === "SUBSCRIBED") await channel.track({ username: currentProfile.username, online_at: new Date().toISOString() });
          });
        channelRef.current = channel;
      } else {
        setMessages(DEMO_MESSAGES[activeRoomId] || []);
        const channel = new BroadcastChannel(`songyu:${activeRoomId}`);
        channel.onmessage = (event: MessageEvent<ChatMessage>) => setMessages((current) => [...current, event.data]);
        channelRef.current = channel;
        setOnlineNames([currentProfile.username, "青禾", "小岛", "山眠", "北桥"]);
      }
    }

    connectRoom();
    return () => {
      cancelled = true;
      if (channelRef.current) {
        if ("unsubscribe" in channelRef.current) channelRef.current.unsubscribe();
        else channelRef.current.close();
      }
      channelRef.current = null;
    };
  }, [activeRoomId, profile]);

  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function handleAuth(event: FormEvent) {
    event.preventDefault();
    setAuthMessage("");
    if (!hasSupabase) {
      const cleanName = username.trim();
      if (cleanName.length < 2) return setAuthMessage("昵称至少需要 2 个字哦");
      const demoProfile = { id: crypto.randomUUID(), username: cleanName };
      sessionStorage.setItem("songyu-demo-profile", JSON.stringify(demoProfile));
      setProfile(demoProfile);
      return;
    }
    if (!email.trim() || password.length < 6 || (authMode === "register" && username.trim().length < 2)) {
      return setAuthMessage("请检查邮箱、昵称和至少 6 位的密码");
    }
    setAuthBusy(true);
    const result = authMode === "register"
      ? await supabase!.auth.signUp({ email: email.trim(), password, options: { data: { username: username.trim() } } })
      : await supabase!.auth.signInWithPassword({ email: email.trim(), password });
    setAuthBusy(false);
    if (result.error) setAuthMessage(result.error.message);
    else if (authMode === "register" && !result.data.session) setAuthMessage("注册成功，请去邮箱完成确认后再登录");
  }

  async function handleSignOut() {
    if (supabase) await supabase.auth.signOut();
    sessionStorage.removeItem("songyu-demo-profile");
    setProfile(null);
  }

  async function sendMessage() {
    const content = draft.trim();
    if (!content || !profile || sendBusy) return;
    setDraft("");
    setSendBusy(true);
    if (supabase) {
      const optimistic: ChatMessage = { id: `pending-${crypto.randomUUID()}`, room_id: activeRoomId, user_id: profile.id, username: profile.username, content, created_at: new Date().toISOString() };
      setMessages((current) => [...current, optimistic]);
      const { error } = await supabase.from("messages").insert({ room_id: activeRoomId, user_id: profile.id, username: profile.username, content });
      if (error) {
        setMessages((current) => current.filter((item) => item.id !== optimistic.id));
        setDraft(content);
      }
    } else {
      const message: ChatMessage = { id: crypto.randomUUID(), room_id: activeRoomId, user_id: profile.id, username: profile.username, content, created_at: new Date().toISOString() };
      setMessages((current) => [...current, message]);
      if (channelRef.current && "postMessage" in channelRef.current) channelRef.current.postMessage(message);
    }
    setSendBusy(false);
  }

  function handleDraftKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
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
            <p className="auth-intro">{hasSupabase ? "简单几步，就可以加入正在发生的聊天。" : "现在是体验模式，起个昵称就能先逛逛。"}</p>

            {hasSupabase && (
              <div className="auth-tabs" role="tablist">
                <button className={authMode === "register" ? "active" : ""} onClick={() => { setAuthMode("register"); setAuthMessage(""); }}>注册</button>
                <button className={authMode === "login" ? "active" : ""} onClick={() => { setAuthMode("login"); setAuthMessage(""); }}>登录</button>
              </div>
            )}

            <form onSubmit={handleAuth} className="auth-form">
              {authMode === "register" && (
                <label>你的昵称<div className="input-wrap"><span>@</span><input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="例如：山间来信" maxLength={18} autoFocus /></div></label>
              )}
              {hasSupabase && <label>邮箱<div className="input-wrap"><span>✉</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" autoFocus={authMode === "login"} /></div></label>}
              {hasSupabase && <label>密码<div className="input-wrap"><span>·</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="至少 6 位" minLength={6} /></div></label>}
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
          {!hasSupabase && <span className="demo-pill">体验模式</span>}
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
                  <p className={message.id.startsWith("pending-") ? "pending" : ""}>{message.content}</p>
                </div>
              </article>
            );
          })}
          <div ref={messageEndRef} />
        </div>

        <div className="composer-wrap">
          <div className="composer">
            <textarea value={draft} onChange={(event) => setDraft(event.target.value.slice(0, 500))} onKeyDown={handleDraftKeyDown} placeholder={`说点什么给「${activeRoom.name}」吧…`} rows={1} />
            <div className="composer-actions"><span>{draft.length}/500 · Enter 发送</span><button onClick={sendMessage} disabled={!draft.trim() || sendBusy} aria-label="发送消息">↑</button></div>
          </div>
        </div>
      </section>

      <aside className={`people-panel ${showPeople ? "show" : ""}`}>
        <div className="people-header"><div><span>在线成员</span><small>{memberCards.length} 人</small></div><button onClick={() => setShowPeople(false)} aria-label="关闭成员列表">×</button></div>
        <div className="people-list">
          {memberCards.map((name, index) => <div className="person" key={name}><span className="avatar" style={{ background: avatarColor(name) }}>{name.slice(0, 1)}</span><span><strong>{name}{name === profile.username ? "（我）" : ""}</strong><small>{index === 0 ? "刚刚还在说话" : index < 3 ? "正在房间里" : "安静听大家聊天"}</small></span><i /></div>)}
        </div>
        <div className="room-card"><span className={`room-symbol ${activeRoom.tone}`}>{activeRoom.symbol}</span><h3>{activeRoom.name}</h3><p>{activeRoom.description}</p><div><span>创建于 2026 年</span><span>公共房间</span></div></div>
      </aside>
    </main>
  );
}
