import { useState, useEffect, useRef } from 'react';
import { api } from './lib/api';
import { fmtTime, initials, cn } from './lib/utils';

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState('auth');
  const [roomList, setRoomList] = useState([]);
  const [activeRoom, setActiveRoom] = useState(null);
  const [dmContacts, setDmContacts] = useState([]);
  const [activeDm, setActiveDm] = useState(null);
  const [msgList, setMsgList] = useState([]);
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [theme, setTheme] = useState('dark');
  const [showAIPanel, setShowAIPanel] = useState(false);
  const msgsEndRef = useRef(null);
  const fileInputRef = useRef(null);
  const wsRef = useRef(null);
  const [presence, setPresence] = useState(new Map());

  useEffect(() => {
    const stored = localStorage.getItem('vaultchat-theme');
    if (stored === 'light' || stored === 'dark') {
      setTheme(stored);
      document.documentElement.classList.toggle('dark', stored === 'dark');
    } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
      document.documentElement.classList.add('dark');
    }
    checkAuth();
  }, []);

  useEffect(() => {
    msgsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [msgList]);

  useEffect(() => {
    if (!user || !activeRoom) return;
    connectWS();
    return () => { wsRef.current?.close(); };
  }, [user, activeRoom]);

  function connectWS() {
    const wsUrl = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', cookie: document.cookie }));
    };

    ws.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        if (data.type === 'message' && data.room_id === activeRoom?.id) {
          setMsgList(prev => prev.some(m => m.id === data.id) ? prev : [...prev, data]);
        }
        if (data.type === 'presence' && data.room_id === activeRoom?.id) {
          setOnlineUsers(data.users || []);
        }
        if (data.type === 'typing' && data.room_id === activeRoom?.id) {
          // Handle typing indicator briefly
        }
        if (data.type === 'dm' && activeDm && (data.sender_id === activeDm.id || data.recipient_id === activeDm.id)) {
          setMsgList(prev => prev.some(m => m.id === data.id) ? prev : [...prev, data]);
        }
        if (data.type === 'dm_sent' && activeDm) {
          setMsgList(prev => prev.some(m => m.id === data.id) ? prev : [...prev, data]);
        }
      } catch {}
    };

    ws.onclose = () => setTimeout(connectWS, 3000);
  }

  async function checkAuth() {
    try {
      const u = await api.auth.me();
      setUser(u);
      setView('chat');
      await loadRooms();
      await loadDmContacts();
    } catch {
      setUser(null);
      setView('auth');
    }
    setLoading(false);
  }

  async function loadRooms() {
    try {
      const r = await api.rooms.list();
      setRoomList(r);
      if (r.length > 0 && !activeRoom) selectRoom(r[0]);
    } catch {}
  }

  async function loadDmContacts() {
    try {
      const c = await api.dms.contacts();
      setDmContacts(c);
    } catch {}
  }

  async function selectRoom(room) {
    setActiveRoom(room);
    setActiveDm(null);
    try {
      const [msgs, members] = await Promise.all([api.messages.list(room.id), api.rooms.members(room.id)]);
      setMsgList(msgs || []);
      setOnlineUsers(members || []);
      wsRef.current?.send(JSON.stringify({ type: 'join_room', room_id: room.id }));
    } catch {
      setMsgList([]);
    }
  }

  async function selectDm(contact) {
    setActiveDm(contact);
    setActiveRoom(null);
    wsRef.current?.close();
    try {
      const msgs = await api.dms.conversation(contact.id);
      setMsgList(msgs || []);
    } catch {
      setMsgList([]);
    }
  }

  async function handleLogin(username, password) {
    await api.auth.login(username, password);
    await checkAuth();
  }

  async function handleRegister(username, password) {
    await api.auth.register(username, password);
    await checkAuth();
  }

  async function handleLogout() {
    await api.auth.logout();
    setUser(null);
    setView('auth');
    setActiveRoom(null);
    setActiveDm(null);
    setMsgList([]);
    wsRef.current?.close();
  }

  async function handleCreateRoom(name) {
    const room = await api.rooms.create(name);
    setRoomList(prev => [...prev, room]);
    selectRoom(room);
  }

  async function handleJoinRoom(code) {
    const room = await api.rooms.join(code);
    setRoomList(prev => prev.some(r => r.id === room.id) ? prev : [...prev, room]);
    selectRoom(room);
  }

  async function handleSend(content) {
    if (!content.trim()) return;
    if (activeRoom) {
      wsRef.current?.send(JSON.stringify({ type: 'chat_message', room_id: activeRoom.id, content }));
    } else if (activeDm) {
      wsRef.current?.send(JSON.stringify({ type: 'dm_message', recipient_id: activeDm.id, content }));
    }
  }

  async function handleFileUpload(file) {
    if (!file) return;
    try {
      await api.uploads.upload(file, activeRoom?.id);
      if (activeRoom) {
        const msgs = await api.messages.list(activeRoom.id);
        setMsgList(msgs || []);
      }
    } catch (err) {
      console.error('Upload failed:', err);
    }
  }

  function toggleTheme() {
    setTheme(prev => {
      const next = prev === 'dark' ? 'light' : 'dark';
      document.documentElement.classList.toggle('dark', next === 'dark');
      localStorage.setItem('vaultchat-theme', next);
      return next;
    });
  }

  if (loading) return <div className="flex h-screen items-center justify-center bg-0 text-3">Loading...</div>;
  if (view === 'auth') return <AuthScreen onLogin={handleLogin} onRegister={handleRegister} />;
  if (view === 'admin') return <AdminPanel user={user} onBack={() => setView('chat')} theme={theme} toggleTheme={toggleTheme} />;

  return (
    <div className="flex h-screen bg-0">
      <Sidebar
        user={user} rooms={roomList} dmContacts={dmContacts}
        activeRoom={activeRoom} activeDm={activeDm}
        onSelectRoom={selectRoom} onSelectDm={selectDm}
        onCreateRoom={handleCreateRoom} onJoinRoom={handleJoinRoom}
        onLogout={handleLogout} onAdmin={() => setView('admin')}
        onRefreshDms={loadDmContacts} theme={theme} toggleTheme={toggleTheme}
      />
      <div className="flex-1 flex flex-col min-w-0">
        {activeRoom || activeDm ? (
          <>
            <Header activeRoom={activeRoom} activeDm={activeDm} onlineUsers={onlineUsers} showAI={showAIPanel} onToggleAI={() => setShowAIPanel(p => !p)} />
            <div className="flex flex-1 min-h-0">
              <div className="flex-1 flex flex-col min-w-0">
                <Messages messages={msgList} me={user} endRef={msgsEndRef} />
                <Input onSend={handleSend} onFile={handleFileUpload} fileRef={fileInputRef} />
              </div>
              {showAIPanel && <AIPanel onClose={() => setShowAIPanel(false)} />}
            </div>
          </>
        ) : <div className="flex-1 flex items-center justify-center text-3">Select a room or DM</div>}
      </div>
    </div>
  );
}

function AuthScreen({ onLogin, onRegister }) {
  const [mode, setMode] = useState('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!username || password.length < 6) { setError('Username required, password 6+ chars'); return; }
    setLoading(true);
    try {
      if (mode === 'login') await onLogin(username, password);
      else await onRegister(username, password);
    } catch (err) {
      setError(err.message);
    }
    setLoading(false);
  }

  return (
    <div className="flex min-h-screen bg-0 items-center justify-center p-4">
      <div className="w-full max-w-sm bg-1 border border-border2 rounded-xl p-6 animate-fadeIn">
        <div className="text-center mb-6">
          <div className="w-12 h-12 rounded-xl bg-accent flex items-center justify-center mx-auto mb-3">
            <svg viewBox="0 0 24 24" className="w-6 h-6 text-accent-fg stroke-current fill-none" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          </div>
          <h1 className="text-xl font-bold text-1">VaultChat</h1>
          <p className="text-xs text-3 mt-1">Encrypted team chat</p>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <input value={username} onChange={e => setUsername(e.target.value)} placeholder="Username" className="w-full px-3 py-2 text-sm bg-2 border border-border3 rounded-lg text-1 outline-none focus:border-4" autoFocus />
          <input value={password} onChange={e => setPassword(e.target.value)} type="password" placeholder="Password" className="w-full px-3 py-2 text-sm bg-2 border border-border3 rounded-lg text-1 outline-none focus:border-4" />
          {error && <div className="text-xs text-destructive bg-destructive rounded px-3 py-2">{error}</div>}
          <button disabled={loading} className="w-full py-2 bg-accent text-accent-fg rounded-lg font-semibold hover:opacity-90 disabled:opacity-40">{loading ? 'Wait...' : mode === 'login' ? 'Sign in' : 'Sign up'}</button>
        </form>
        <button onClick={() => setMode(mode === 'login' ? 'register' : 'login')} className="w-full mt-4 text-sm text-2 hover:text-1">{mode === 'login' ? 'Create account' : 'Sign in'}</button>
      </div>
    </div>
  );
}

function Sidebar({ user, rooms, dmContacts, activeRoom, activeDm, onSelectRoom, onSelectDm, onCreateRoom, onJoinRoom, onLogout, onAdmin, theme, toggleTheme }) {
  const [showCreate, setShowCreate] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [name, setName] = useState('');

  return (
    <div className="w-52 bg-sidebar border-r border-sidebar-border flex flex-col shrink-0">
      <div className="h-11 px-3 flex items-center justify-between border-b border-border2">
        <span className="font-semibold text-1">VaultChat</span>
        <button onClick={toggleTheme} className="text-xs text-3 hover:text-1">{theme === 'dark' ? '☀' : '☾'}</button>
      </div>
      <div className="px-2 py-2 border-b border-border1 flex items-center gap-2">
        <div className="w-6 h-6 rounded-full bg-info flex items-center justify-center text-[10px] text-info">{initials(user?.username)}</div>
        <span className="text-xs text-2 truncate">{user?.username}</span>
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="px-2 pt-3 pb-1 text-[10px] text-3 uppercase font-semibold flex justify-between">
          <span>Rooms</span>
          <span className="flex gap-1">
            <button onClick={() => setShowJoin(true)} className="hover:text-1">#</button>
            <button onClick={() => setShowCreate(true)} className="hover:text-1">+</button>
          </span>
        </div>
        {rooms.map(r => (
          <button key={r.id} onClick={() => onSelectRoom(r)} className={cn('w-full px-2 py-1.5 text-left text-sm hover:bg-3 rounded', activeRoom?.id === r.id ? 'bg-3 text-1' : 'text-2')}># {r.name}</button>
        ))}
        <div className="px-2 pt-3 pb-1 text-[10px] text-3 uppercase font-semibold">Direct Messages</div>
        {dmContacts.map(c => (
          <button key={c.id} onClick={() => onSelectDm(c)} className={cn('w-full px-2 py-1.5 text-left text-sm hover:bg-3 rounded', activeDm?.id === c.id ? 'bg-3 text-1' : 'text-2')}>{initials(c.username)} {c.username}</button>
        ))}
      </div>
      <div className="p-2 border-t border-border1 flex gap-1">
        {user?.is_admin && <button onClick={onAdmin} className="flex-1 py-1.5 text-xs text-2 border border-border3 rounded hover:bg-3">Admin</button>}
        <button onClick={onLogout} className="flex-1 py-1.5 text-xs text-2 border border-border3 rounded hover:bg-destructive hover:text-1">Logout</button>
      </div>
      {showCreate && (
        <Modal onClose={() => setShowCreate(false)} title="Create Room">
          <input value={name} onChange={e => setName(e.target.value)} placeholder="Room name" className="w-full px-3 py-2 text-sm bg-2 border border-border3 rounded mb-3 outline-none" autoFocus />
          <div className="flex gap-2">
            <button onClick={() => setShowCreate(false)} className="flex-1 py-2 text-sm border border-border3 rounded hover:bg-3">Cancel</button>
            <button onClick={async () => { await onCreateRoom(name); setName(''); setShowCreate(false); }} className="flex-1 py-2 text-sm bg-accent text-accent-fg rounded font-semibold">Create</button>
          </div>
        </Modal>
      )}
      {showJoin && (
        <Modal onClose={() => setShowJoin(false)} title="Join Room">
          <input value={name} onChange={e => setName(e.target.value.toUpperCase())} placeholder="Invite code" className="w-full px-3 py-2 text-sm bg-2 border border-border3 rounded mb-3 font-mono outline-none" autoFocus />
          <div className="flex gap-2">
            <button onClick={() => setShowJoin(false)} className="flex-1 py-2 text-sm border border-border3 rounded hover:bg-3">Cancel</button>
            <button onClick={async () => { await onJoinRoom(name); setName(''); setShowJoin(false); }} className="flex-1 py-2 text-sm bg-accent text-accent-fg rounded font-semibold">Join</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Modal({ onClose, title, children }) {
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-1 border border-border3 rounded-xl p-5 w-72 animate-slideIn" onClick={e => e.stopPropagation()}>
        <h3 className="text-base font-medium text-1 mb-3">{title}</h3>
        {children}
      </div>
    </div>
  );
}

function Header({ activeRoom, activeDm, onlineUsers, showAI, onToggleAI }) {
  return (
    <div className="h-11 px-4 flex items-center justify-between border-b border-border2 bg-1">
      <span className="text-sm font-medium text-1">{activeRoom ? `# ${activeRoom.name}` : activeDm ? activeDm.username : ''}</span>
      <div className="flex items-center gap-2">
        {activeRoom && <span className="text-xs text-3">{onlineUsers.length} online</span>}
        <button onClick={onToggleAI} className={cn('px-2 py-1 text-xs rounded', showAI ? 'bg-accent-light border border-accent text-1' : 'bg-2 text-2 hover:bg-3')}>AI</button>
      </div>
    </div>
  );
}

function Messages({ messages, me, endRef }) {
  return (
    <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-1.5">
      {messages.length === 0 && <div className="flex-1 flex items-center justify-center text-3 text-sm">No messages</div>}
      {messages.map(m => {
        const mine = m.user_id === me?.id || m.sender_id === me?.id;
        return (
          <div key={m.id} className={cn('flex flex-col gap-0.5', mine ? 'items-end' : 'items-start')}>
            <div className="text-[10px] text-3">{m.username || m.sender_name} · {fmtTime(m.created_at)}</div>
            <div className={cn('px-3 py-1.5 rounded-lg text-sm max-w-[70%] break-words', mine ? 'bg-accent text-accent-fg' : 'bg-2 border border-border2')}>
              {m.content}
              {m.attachment_filename && (
                <a href={`/api/uploads/${m.attachment_filename}`} target="_blank" className="block text-xs mt-1 underline opacity-70">📎 {m.attachment_original_name}</a>
              )}
            </div>
          </div>
        );
      })}
      <div ref={endRef} />
    </div>
  );
}

function Input({ onSend, onFile, fileRef }) {
  const [text, setText] = useState('');
  return (
    <div className="px-3 py-2 border-t border-border2 bg-1 flex items-center gap-2">
      <button onClick={() => fileRef.current?.click()} className="w-7 h-7 rounded bg-2 flex items-center justify-center text-2 hover:bg-3">📎</button>
      <input type="file" ref={fileRef} className="hidden" onChange={e => { Array.from(e.target.files || []).forEach(onFile); e.target.value = ''; }} />
      <input value={text} onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), onSend(text), setText(''))} placeholder="Message..." className="flex-1 px-3 py-1.5 text-sm bg-2 border border-border3 rounded-full outline-none focus:border-4" />
      <button onClick={() => { onSend(text); setText(''); }} disabled={!text.trim()} className="w-7 h-7 rounded-full bg-accent flex items-center justify-center text-accent-fg disabled:opacity-30">→</button>
    </div>
  );
}

function AIPanel({ onClose }) {
  const [msgs, setMsgs] = useState([]);
  const [input, setInput] = useState('');

  return (
    <div className="w-64 bg-sidebar border-l border-sidebar-border flex flex-col animate-slideInRight">
      <div className="h-11 px-3 flex items-center justify-between border-b border-border2">
        <span className="text-sm font-medium text-1">VaultBot</span>
        <button onClick={onClose} className="text-2 hover:text-1">×</button>
      </div>
      <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1.5">
        <div className="text-xs text-3 p-2 bg-accent-light rounded">Hi! I'm VaultBot. Set GEMINI_API_KEY to enable AI features.</div>
        {msgs.map((m, i) => <div key={i} className={cn('text-xs p-2 rounded', m.role === 'user' ? 'bg-2' : 'bg-accent-light')}>{m.text}</div>)}
      </div>
      <div className="p-2 border-t border-border2">
        <input value={input} onChange={e => setInput(e.target.value)} placeholder="Ask..." className="w-full px-2 py-1.5 text-xs bg-2 border border-border3 rounded" disabled />
      </div>
    </div>
  );
}

function AdminPanel({ user, onBack, theme, toggleTheme }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.admin.users().then(setUsers).catch(() => {}).finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="flex h-screen items-center justify-center text-3">Loading...</div>;
  if (!user?.is_admin) { onBack(); return null; }

  return (
    <div className="flex h-screen">
      <div className="w-52 bg-sidebar border-r border-sidebar-border flex flex-col">
        <div className="h-11 px-3 flex items-center border-b border-border2">
          <button onClick={onBack} className="text-xs text-2 hover:text-1">← Back</button>
        </div>
        <div className="px-3 py-3 text-sm font-semibold text-1">Admin Panel</div>
        <div className="flex-1" />
        <div className="p-2 border-t border-border1">
          <button onClick={toggleTheme} className="w-full py-1.5 text-xs border border-border3 rounded hover:bg-3">{theme === 'dark' ? '☀ Light' : '☾ Dark'}</button>
        </div>
      </div>
      <div className="flex-1 p-6 overflow-y-auto">
        <h2 className="text-lg font-semibold text-1 mb-4">Users ({users.length})</h2>
        <div className="flex flex-col gap-2">
          {users.map(u => (
            <div key={u.id} className="flex items-center gap-3 px-3 py-2 bg-1 border border-border2 rounded">
              <div className="w-6 h-6 rounded-full bg-3 flex items-center justify-center text-[10px] text-2">{initials(u.username)}</div>
              <span className="flex-1 text-sm text-1">{u.username}</span>
              <span className="text-xs text-3">{u.is_admin ? 'admin' : 'user'}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
