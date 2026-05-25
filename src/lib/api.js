// API client for VaultChat - Supabase backend
import { supabase } from './supabase';

export const api = {
  auth: {
    me: async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');
      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', user.id)
        .maybeSingle();
      return { ...profile, email: user.email };
    },

    login: async (email, password) => {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message);
    },

    register: async (email, password, username) => {
      const { error } = await supabase.auth.signUp({
        email,
        password,
        options: { data: { username } },
      });
      if (error) throw new Error(error.message);
    },

    logout: async () => {
      await supabase.auth.signOut();
    },

    onAuthChange: (callback) => {
      return supabase.auth.onAuthStateChange((_event, session) => {
        callback(session?.user ?? null);
      });
    },
  },

  rooms: {
    list: async () => {
      const { data, error } = await supabase
        .from('rooms')
        .select(`
          *,
          room_members!inner(user_id)
        `);
      if (error) throw new Error(error.message);
      return data || [];
    },

    create: async (name) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const code = crypto.randomUUID().slice(0, 8).toUpperCase();
      const { data: room, error } = await supabase
        .from('rooms')
        .insert({ name, code, owner_id: user.id })
        .select()
        .single();
      if (error) throw new Error(error.message);

      // Auto-join the creator
      await supabase.from('room_members').insert({ room_id: room.id, user_id: user.id });
      return room;
    },

    join: async (code) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { data: room, error } = await supabase
        .from('rooms')
        .select('*')
        .eq('code', code)
        .maybeSingle();
      if (error || !room) throw new Error('Room not found');

      await supabase.from('room_members').insert({ room_id: room.id, user_id: user.id });
      return room;
    },

    members: async (roomId) => {
      const { data, error } = await supabase
        .from('room_members')
        .select('profiles:id(username, avatar_kind, avatar_value)')
        .eq('room_id', roomId);
      if (error) throw new Error(error.message);
      return (data || []).map(m => m.profiles);
    },

    leave: async (roomId) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');
      await supabase.from('room_members')
        .delete()
        .eq('room_id', roomId)
        .eq('user_id', user.id);
    },
  },

  messages: {
    list: async (roomId, limit = 100) => {
      const { data, error } = await supabase
        .from('messages')
        .select('*, profiles:user_id(username)')
        .eq('room_id', roomId)
        .order('created_at', { ascending: true })
        .limit(limit);
      if (error) throw new Error(error.message);
      return (data || []).map(m => ({ ...m, username: m.profiles?.username }));
    },

    send: async (roomId, content) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { data, error } = await supabase
        .from('messages')
        .insert({ room_id: roomId, user_id: user.id, content })
        .select('*, profiles:user_id(username)')
        .single();
      if (error) throw new Error(error.message);
      return { ...data, username: data.profiles?.username };
    },

    edit: async (id, content) => {
      const { error } = await supabase
        .from('messages')
        .update({ content, edited_at: new Date().toISOString() })
        .eq('id', id);
      if (error) throw new Error(error.message);
    },

    delete: async (id) => {
      const { error } = await supabase
        .from('messages')
        .delete()
        .eq('id', id);
      if (error) throw new Error(error.message);
    },

    subscribe: (roomId, onMessage) => {
      return supabase
        .channel(`room:${roomId}`)
        .on('postgres_changes', {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `room_id=eq.${roomId}`,
        }, async (payload) => {
          const { data: profile } = await supabase
            .from('profiles')
            .select('username')
            .eq('id', payload.new.user_id)
            .maybeSingle();
          onMessage({ ...payload.new, username: profile?.username });
        })
        .subscribe();
    },

    unsubscribe: (roomId) => {
      supabase.channel(`room:${roomId}`).unsubscribe();
    },
  },

  dms: {
    contacts: async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { data: sent } = await supabase
        .from('dms')
        .select('recipient_id')
        .eq('sender_id', user.id);
      const { data: received } = await supabase
        .from('dms')
        .select('sender_id')
        .eq('recipient_id', user.id);

      const contactIds = [...new Set([
        ...(sent || []).map(d => d.recipient_id),
        ...(received || []).map(d => d.sender_id),
      ])];

      if (contactIds.length === 0) return [];

      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .in('id', contactIds);
      if (error) throw new Error(error.message);
      return data || [];
    },

    conversation: async (otherUserId, limit = 100) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { data, error } = await supabase
        .from('dms')
        .select('*, sender:profiles!dms_sender_id_fkey(username)')
        .or(`and(sender_id.eq.${user.id},recipient_id.eq.${otherUserId}),and(sender_id.eq.${otherUserId},recipient_id.eq.${user.id})`)
        .order('created_at', { ascending: true })
        .limit(limit);
      if (error) throw new Error(error.message);
      return (data || []).map(d => ({ ...d, sender_name: d.sender?.username }));
    },

    send: async (recipientId, content) => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { data, error } = await supabase
        .from('dms')
        .insert({ sender_id: user.id, recipient_id: recipientId, content })
        .select('*, sender:profiles!dms_sender_id_fkey(username)')
        .single();
      if (error) throw new Error(error.message);
      return { ...data, sender_name: data.sender?.username };
    },

    subscribe: (otherUserId, onMessage) => {
      const { data: { user } } = supabase.auth.getUser();
      return supabase
        .channel(`dm:${[user?.id, otherUserId].sort().join(':')}`)
        .on('postgres_changes', {
          event: 'INSERT',
          schema: 'public',
          table: 'dms',
        }, async (payload) => {
          const newMsg = payload.new;
          if (newMsg.sender_id === otherUserId || newMsg.recipient_id === otherUserId) {
            const { data: profile } = await supabase
              .from('profiles')
              .select('username')
              .eq('id', newMsg.sender_id)
              .maybeSingle();
            onMessage({ ...newMsg, sender_name: profile?.username });
          }
        })
        .subscribe();
    },
  },

  admin: {
    users: async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .order('created_at', { ascending: true });
      if (error) throw new Error(error.message);
      return data || [];
    },

    updateUser: async (id, updates) => {
      const { error } = await supabase
        .from('profiles')
        .update(updates)
        .eq('id', id);
      if (error) throw new Error(error.message);
    },

    deleteRoom: async (id) => {
      const { error } = await supabase
        .from('rooms')
        .delete()
        .eq('id', id);
      if (error) throw new Error(error.message);
    },

    stats: async () => {
      const { count: users } = await supabase.from('profiles').select('*', { count: 'exact', head: true });
      const { count: rooms } = await supabase.from('rooms').select('*', { count: 'exact', head: true });
      const { count: messages } = await supabase.from('messages').select('*', { count: 'exact', head: true });
      return { users: users || 0, rooms: rooms || 0, messages: messages || 0 };
    },
  },
};
