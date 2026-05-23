/*
  # VaultChat - Initial Schema

  1. New Tables
    - `profiles`
      - `id` (uuid, primary key, references auth.users)
      - `username` (text, unique, not null)
      - `is_admin` (boolean, default false)
      - `is_disabled` (boolean, default false)
      - `avatar_kind` (text, default 'initials')
      - `avatar_value` (text, nullable)
      - `last_seen_at` (timestamptz, nullable)
      - `created_at` (timestamptz, default now())
    - `rooms`
      - `id` (uuid, primary key)
      - `name` (text, not null)
      - `code` (text, unique, not null)
      - `owner_id` (uuid, references profiles)
      - `created_at` (timestamptz, default now())
    - `room_members`
      - `room_id` (uuid, references rooms)
      - `user_id` (uuid, references profiles)
      - `joined_at` (timestamptz, default now())
      - Primary key (room_id, user_id)
    - `messages`
      - `id` (uuid, primary key)
      - `room_id` (uuid, references rooms)
      - `user_id` (uuid, references profiles)
      - `content` (text, default '')
      - `message_type` (text, default 'message')
      - `attachment_filename` (text, nullable)
      - `attachment_original_name` (text, nullable)
      - `attachment_mime_type` (text, nullable)
      - `attachment_size` (integer, nullable)
      - `reply_to_id` (uuid, nullable, references messages)
      - `edited_at` (timestamptz, nullable)
      - `created_at` (timestamptz, default now())
    - `dms`
      - `id` (uuid, primary key)
      - `sender_id` (uuid, references profiles)
      - `recipient_id` (uuid, references profiles)
      - `content` (text, default '')
      - `attachment_filename` (text, nullable)
      - `attachment_original_name` (text, nullable)
      - `attachment_mime_type` (text, nullable)
      - `attachment_size` (integer, nullable)
      - `reply_to_id` (uuid, nullable)
      - `edited_at` (timestamptz, nullable)
      - `created_at` (timestamptz, default now())

  2. Security
    - Enable RLS on all tables
    - Profiles: users can read all, update own
    - Rooms: members can read, authenticated can create
    - Room members: members can read, authenticated can join/leave
    - Messages: room members can read/send, own messages can edit/delete
    - DMs: participants can read/send their own conversations

  3. Important Notes
    - Uses Supabase Auth for user registration/login (email field stores username)
    - Profile auto-created via trigger on auth.users insert
    - All IDs are UUIDs (Supabase standard)
*/

-- Profiles table (extends auth.users)
CREATE TABLE IF NOT EXISTS profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text UNIQUE NOT NULL,
  is_admin boolean DEFAULT false,
  is_disabled boolean DEFAULT false,
  avatar_kind text DEFAULT 'initials',
  avatar_value text,
  last_seen_at timestamptz,
  created_at timestamptz DEFAULT now()
);

-- Auto-create profile on signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
BEGIN
  INSERT INTO public.profiles (id, username)
  VALUES (NEW.id, NEW.raw_user_meta_data->>'username');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Rooms
CREATE TABLE IF NOT EXISTS rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  code text UNIQUE NOT NULL,
  owner_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at timestamptz DEFAULT now()
);

-- Room members
CREATE TABLE IF NOT EXISTS room_members (
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  joined_at timestamptz DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);

-- Messages
CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  content text DEFAULT '',
  message_type text DEFAULT 'message',
  attachment_filename text,
  attachment_original_name text,
  attachment_mime_type text,
  attachment_size integer,
  reply_to_id uuid REFERENCES messages(id) ON DELETE SET NULL,
  edited_at timestamptz,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);

-- Direct messages
CREATE TABLE IF NOT EXISTS dms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  content text DEFAULT '',
  attachment_filename text,
  attachment_original_name text,
  attachment_mime_type text,
  attachment_size integer,
  reply_to_id uuid,
  edited_at timestamptz,
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_dms_pair ON dms(sender_id, recipient_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dms_recipient ON dms(recipient_id, created_at);

-- ─── RLS Policies ──────────────────────────────────────────────────────────

-- Profiles
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can view profiles" ON profiles FOR SELECT TO authenticated USING (true);
CREATE POLICY "Users can update own profile" ON profiles FOR UPDATE TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- Rooms
ALTER TABLE rooms ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Room members can view rooms" ON rooms FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM room_members WHERE room_members.room_id = rooms.id AND room_members.user_id = auth.uid()));
CREATE POLICY "Authenticated users can create rooms" ON rooms FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = owner_id);
CREATE POLICY "Room owner can delete rooms" ON rooms FOR DELETE TO authenticated
  USING (auth.uid() = owner_id);

-- Room members
ALTER TABLE room_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Room members can view membership" ON room_members FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM room_members rm WHERE rm.room_id = room_members.room_id AND rm.user_id = auth.uid()));
CREATE POLICY "Authenticated users can join rooms" ON room_members FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can leave rooms" ON room_members FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- Messages
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Room members can view messages" ON messages FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM room_members WHERE room_members.room_id = messages.room_id AND room_members.user_id = auth.uid()));
CREATE POLICY "Room members can send messages" ON messages FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM room_members WHERE room_members.room_id = messages.room_id AND room_members.user_id = auth.uid()));
CREATE POLICY "Users can edit own messages" ON messages FOR UPDATE TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can delete own messages" ON messages FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- DMs
ALTER TABLE dms ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view their DMs" ON dms FOR SELECT TO authenticated
  USING (auth.uid() = sender_id OR auth.uid() = recipient_id);
CREATE POLICY "Users can send DMs" ON dms FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = sender_id);
CREATE POLICY "Users can edit own DMs" ON dms FOR UPDATE TO authenticated
  USING (auth.uid() = sender_id) WITH CHECK (auth.uid() = sender_id);
CREATE POLICY "Users can delete own DMs" ON dms FOR DELETE TO authenticated
  USING (auth.uid() = sender_id);
