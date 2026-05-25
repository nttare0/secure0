// API client for VaultChat - SQLite backend

const API_BASE = '/api';

async function request(path, options = {}) {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...options.headers },
      credentials: 'include',
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  } catch (err) {
    if (err.message && !err.message.includes('fetch')) {
      throw err;
    }
    throw new Error('Network error - is the server running?');
  }
}

export const api = {
  auth: {
    me: () => request('/auth/me'),
    login: (username, password) => request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
    register: (username, password) => request('/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) }),
    logout: () => request('/auth/logout', { method: 'POST' }),
  },
  rooms: {
    list: () => request('/rooms'),
    create: (name) => request('/rooms', { method: 'POST', body: JSON.stringify({ name }) }),
    join: (code) => request('/rooms/join', { method: 'POST', body: JSON.stringify({ code }) }),
    members: (roomId) => request(`/rooms/${roomId}/members`),
    leave: (roomId) => request(`/rooms/${roomId}/leave`, { method: 'POST' }),
  },
  messages: {
    list: (roomId, limit = 100) => request(`/rooms/${roomId}/messages?limit=${limit}`),
    send: (roomId, content) => request(`/rooms/${roomId}/messages`, { method: 'POST', body: JSON.stringify({ content }) }),
    edit: (id, content) => request(`/messages/${id}`, { method: 'PATCH', body: JSON.stringify({ content }) }),
    delete: (id) => request(`/messages/${id}`, { method: 'DELETE' }),
  },
  dms: {
    contacts: () => request('/dms/contacts'),
    conversation: (userId, limit = 100) => request(`/dms/${userId}?limit=${limit}`),
    send: (recipientId, content) => request(`/dms/${recipientId}`, { method: 'POST', body: JSON.stringify({ recipient_id: recipientId, content }) }),
  },
  uploads: {
    upload: async (file, roomId) => {
      const formData = new FormData();
      formData.append('file', file);
      if (roomId) formData.append('room_id', roomId);
      const res = await fetch(`${API_BASE}/uploads`, { method: 'POST', body: formData, credentials: 'include' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Upload failed');
      }
      return res.json();
    },
    url: (id) => `/api/uploads/${id}`,
  },
  admin: {
    users: () => request('/admin/users'),
    updateUser: (id, body) => request(`/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    deleteRoom: (id) => request(`/admin/rooms/${id}`, { method: 'DELETE' }),
  },
};
