import { useState, useEffect, useRef } from 'react';
import { api } from './lib/api';
import { supabase } from './lib/supabase';
import { fmtTime, initials, cn } from './lib/utils';

export default function App() {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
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
  const channelRef = useRef(null);

  useEffect(() => {
    const stored = localStorage.getItem('vaultchat-theme');
    if (stored === 'light' || stored === 'dark') {
      setTheme(stored);
      document.documentElement.classList.toggle('dark', stored === 'dark');
    } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
      document.documentElement.classList.add('dark');
    }

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        if (session?.user) {
          setUser(session.user);
          loadProfile(session.user.id);
          setView('chat');
        } else {
          setUser(null);
          setProfile(null);
          setView('auth');
        }
        setLoading(false);
      }
    );

    // Check existing session
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setUser(session.user);
        loadProfile(session.user.id);
        setView('chat');
      }
      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (profile && view === 'chat') {
      loadRooms();
      loadDmContacts();
    }
  }, [profile, view]);

  useEffect(() => {
    msgsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [msgList]);

  async function loadProfile(userId) {
    try {
      const p = await api.auth.me();
      setProfile(p);
    } catch {
      setProfile(null);
    }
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
    // Unsubscribe from previous channel
    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
    }

    setActiveRoom(room);
    setActiveDm(null);
    try {
      const [msgs, members] = await Promise.all([
        api.messages.list(room.id),
        api.rooms.members(room.id),
      ]);
      setMsgList(msgs || []);
      setOnlineUsers(members || []);

      // Subscribe to real-time messages
      const ch = api.messages.subscribe(room.id, (msg) => {
        setMsgList(prev => prev.some(m => m.id === msg.id) ? prev : [...prev, msg]);
      });
      channelRef.current = ch;
    } catch (err) {
      console.error('Room select error:', err);
      setMsgList([]);
    }
  }

  async function selectDm(contact) {
    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
    }

    setActiveDm(contact);
    setActiveRoom(null);
    try {
      const msgs = await api.dms.conversation(contact.id);
      setMsgList(msgs || []);

      const ch = api.dms.subscribe(contact.id, (msg) => {
        setMsgList(prev => prev.some(m => m.id === msg.id) ? prev : [...prev, msg]);
      });
      channelRef.current = ch;
    } catch (err) {
      console.error('DM select error:', err);
      setMsgList([]);
    }
  }

  async function handleLogin(email, password) {
    await api.auth.login(email, password);
  }

  async function handleRegister(email, password, username) {
    await api.auth.register(email, password, username);
  }

  async function handleLogout() {
    if (channelRef.current) supabase.removeChannel(channelRef.current);
    await api.auth.logout();
    setUser(null);
    setProfile(null);
    setView('auth');
    setActiveRoom(null);
    setActiveDm(null);
    setMsgList([]);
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
    try {
      if (activeRoom) {
        await api.messages.send(activeRoom.id, content);
      } else if (activeDm) {
        await api.dms.send(activeDm.id, content);
      }
    } catch (err) {
      console.error('Send error:', err);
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
  if (view === 'admin') return <AdminPanel profile={profile} onBack={() => setView('chat')} theme={theme} toggleTheme={toggleTheme} />;

  return (
    <div className="flex h-screen bg-0">
      <Sidebar
        profile={profile} rooms={roomList} dmContacts={dmContacts}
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
                <Messages messages={msgList} me={profile} endRef={msgsEndRef} />
                <Input onSend={handleSend} onFile={() => {}} fileRef={fileInputRef} />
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
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!email || password.length < 6) { setError('Email required, password 6+ chars'); return; }
    if (mode === 'register' && !username.trim()) { setError('Username required'); return; }
    setLoading(true);
    try {
      if (mode === 'login') await onLogin(email, password);
      else await onRegister(email, password, username);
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
          <input value={email} onChange={e => setEmail(e.target.value)} type="email" placeholder="Email" className="w-full px-3 py-2 text-sm bg-2 border border-border3 rounded-lg text-1 outline-none focus:border-4" autoFocus />
          {mode === 'register' && (
            <input value={username} onChange={e => setUsername(e.target.value)} placeholder="Username" maxLength={24} className="w-full px-3 py-2 text-sm bg-2 border border-border3 rounded-lg text-1 outline-none focus:border-4" />
          )}
          <input value={password} onChange={e => setPassword(e.target.value)} type="password" placeholder="Password" className="w-full px-3 py-2 text-sm bg-2 border border-border3 rounded-lg text-1 outline-none focus:border-4" />
          {error && <div className="text-xs text-destructive bg-destructive rounded px-3 py-2">{error}</div>}
          <button disabled={loading} className="w-full py-2 bg-accent text-accent-fg rounded-lg font-semibold hover:opacity-90 disabled:opacity-40">{loading ? 'Wait...' : mode === 'login' ? 'Sign in' : 'Sign up'}</button>
        </form>
        <button onClick={() => setMode(mode === 'login' ? 'register' : 'login')} className="w-full mt-4 text-sm text-2 hover:text-1">{mode === 'login' ? 'Create account' : 'Sign in'}</button>
      </div>
    </div>
  );
}

function Sidebar({ profile, rooms, dmContacts, activeRoom, activeDm, onSelectRoom, onSelectDm, onCreateRoom, onJoinRoom, onLogout, onAdmin, theme, toggleTheme }) {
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
        <div className="w-6 h-6 rounded-full bg-info flex items-center justify-center text-[10px] text-info">{initials(profile?.username)}</div>
        <span className="text-xs text-2 truncate">{profile?.username}</span>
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
        {profile?.is_admin && <button onClick={onAdmin} className="flex-1 py-1.5 text-xs text-2 border border-border3 rounded hover:bg-3">Admin</button>}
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
  return (
    <div className="w-64 bg-sidebar border-l border-sidebar-border flex flex-col animate-slideInRight">
      <div className="h-11 px-3 flex items-center justify-between border-b border-border2">
        <span className="text-sm font-medium text-1">VaultBot</span>
        <button onClick={onClose} className="text-2 hover:text-1">×</button>
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        <div className="text-xs text-3 p-2 bg-accent-light rounded">Hi! I'm VaultBot. AI features coming soon.</div>
      </div>
    </div>
  );
}

function AdminPanel({ profile, onBack, theme, toggleTheme }) {
  const [users, setUsers] = useState([]);
  const [stats, setStats] = useState({ users: 0, rooms: 0, messages: 0 });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!profile?.is_admin) { onBack(); return; }
    Promise.all([api.admin.users(), api.admin.stats()])
      .then(([u, s]) => { setUsers(u); setStats(s); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [profile?.is_admin]);

  if (loading) return <div className="flex h-screen items-center justify-center text-3">Loading...</div>;
  if (!profile?.is_admin) { onBack(); return null; }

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
        <h2 className="text-lg font-semibold text-1 mb-4">Dashboard</h2>
        <div className="grid grid-cols-3 gap-4 mb-6">
          {[
            ['Users', stats.users],
            ['Rooms', stats.rooms],
            ['Messages', stats.messages],
          ].map(([l, v]) => (
            <div key={l} className="bg-1 border border-border2 rounded-lg p-4">
              <div className="text-2xl font-bold text-1">{v}</div>
              <div className="text-xs text-3">{l}</div>
            </div>
          ))}
        </div>
        <h3 className="text-base font-semibold text-1 mb-3">Users ({users.length})</h3>
        <div className="flex flex-col gap-2">
          {users.map(u => (
            <div key={u.id} className="flex items-center gap-3 px-3 py-2 bg-1 border border-border2 rounded">
              <div className="w-6 h-6 rounded-full bg-3 flex items-center justify-center text-[10px] text-2">{initials(u.username)}</div>
              <span className="flex-1 text-sm text-1">{u.username}</span>
              <span className="text-xs text-3">{u.is_admin ? 'admin' : 'user'}</span>
              {!u.is_admin && (
                <button onClick={async () => { await api.admin.updateUser(u.id, { is_admin: true }); setUsers(prev => prev.map(p => p.id === u.id ? { ...p, is_admin: true } : p)); }} className="text-xs text-accent hover:underline">promote</button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
