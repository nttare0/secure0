/*
  # VaultChat - Extended Schema for AI Assistant, Calls, and Attachments

  1. New Tables
    - `attachments`
      - `id` (uuid, primary key)
      - `user_id` (uuid, references profiles)
      - `filename` (text, not null)
      - `original_name` (text)
      - `mime_type` (text)
      - `size` (integer)
      - `storage_path` (text, not null)
      - `created_at` (timestamptz, default now())
    - `ai_conversations`
      - `id` (uuid, primary key)
      - `user_id` (uuid, references profiles)
      - `messages` (jsonb, default '[]')
      - `updated_at` (timestamptz, default now())
    - `call_signals`
      - `id` (uuid, primary key)
      - `room_id` (uuid, references rooms, nullable)
      - `caller_id` (uuid, references profiles)
      - `callee_id` (uuid, references profiles, nullable for group calls)
      - `call_type` (text, default 'video')
      - `status` (text, default 'pending')
      - `offer` (text, nullable)
      - `answer` (text, nullable)
      - `ice_candidates` (jsonb, default '[]')
      - `created_at` (timestamptz, default now())
    - `typing_events`
      - `id` (uuid, primary key)
      - `room_id` (uuid, references rooms)
      - `user_id` (uuid, references profiles)
      - `is_typing` (boolean, default true)
      - `created_at` (timestamptz, default now())

  2. Extended Columns
    - `profiles` table: add `wallpaper_url`, `display_name`, `bio`
    - `messages` table: add `attachment_id` foreign key

  3. Security
    - Enable RLS on all new tables
    - Attachments: users can read own, room members can read via message
    - AI conversations: users can only access own conversations
    - Call signals: participants only
    - Typing events: room members only

  4. Important Notes
    - Attachments stored in Supabase Storage 'attachments' bucket
    - AI conversations store full message history as JSONB
    - Call signals for WebRTC signaling (offer/answer/ICE exchange)
*/

-- ─── Attachments Table ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  filename text NOT NULL,
  original_name text,
  mime_type text,
  size integer,
  storage_path text NOT NULL,
  created_at timestamptz DEFAULT now()
);

-- ─── AI Conversations Table ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ai_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  messages jsonb DEFAULT '[]'::jsonb,
  updated_at timestamptz DEFAULT now()
);

-- ─── Call Signals Table (WebRTC signaling) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS call_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid REFERENCES rooms(id) ON DELETE CASCADE,
  caller_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  callee_id uuid REFERENCES profiles(id) ON DELETE CASCADE,
  call_type text DEFAULT 'video',
  status text DEFAULT 'pending',
  offer text,
  answer text,
  ice_candidates jsonb DEFAULT '[]'::jsonb,
  created_at timestamptz DEFAULT now()
);

-- ─── Typing Events Table ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS typing_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  is_typing boolean DEFAULT true,
  created_at timestamptz DEFAULT now()
);

-- ─── Extend profiles table ──────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'profiles' AND column_name = 'wallpaper_url'
  ) THEN
    ALTER TABLE profiles ADD COLUMN wallpaper_url text;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'profiles' AND column_name = 'display_name'
  ) THEN
    ALTER TABLE profiles ADD COLUMN display_name text;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'profiles' AND column_name = 'bio'
  ) THEN
    ALTER TABLE profiles ADD COLUMN bio text;
  END IF;
END $$;

-- ─── Extend messages table with attachment reference ─────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'messages' AND column_name = 'attachment_id'
  ) THEN
    ALTER TABLE messages ADD COLUMN attachment_id uuid REFERENCES attachments(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ─── Extend dms table with attachment reference ─────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'dms' AND column_name = 'attachment_id'
  ) THEN
    ALTER TABLE dms ADD COLUMN attachment_id uuid REFERENCES attachments(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ─── Indexes ────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_attachments_user ON attachments(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_call_signals_participants ON call_signals(caller_id, callee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_typing_room ON typing_events(room_id, created_at DESC);

-- ─── RLS Policies ───────────────────────────────────────────────────────────

-- Attachments
ALTER TABLE attachments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own attachments" ON attachments FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY "Users can create attachments" ON attachments FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

-- AI Conversations
ALTER TABLE ai_conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can manage own AI conversations" ON ai_conversations FOR ALL TO authenticated
  USING (auth.uid() = user_id);

-- Call Signals
ALTER TABLE call_signals ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Call participants can view signals" ON call_signals FOR SELECT TO authenticated
  USING (auth.uid() = caller_id OR auth.uid() = callee_id OR 
         (room_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM room_members WHERE room_members.room_id = call_signals.room_id AND room_members.user_id = auth.uid()
         )));
CREATE POLICY "Users can create call signals" ON call_signals FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = caller_id);
CREATE POLICY "Users can update call signals" ON call_signals FOR UPDATE TO authenticated
  USING (auth.uid() = caller_id OR auth.uid() = callee_id);

-- Typing Events
ALTER TABLE typing_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Room members can view typing events" ON typing_events FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM room_members WHERE room_members.room_id = typing_events.room_id AND room_members.user_id = auth.uid()
  ));
CREATE POLICY "Room members can create typing events" ON typing_events FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT 1 FROM room_members WHERE room_members.room_id = typing_events.room_id AND room_members.user_id = auth.uid()
  ));

-- ─── Cleanup old typing events function ─────────────────────────────────────
CREATE OR REPLACE FUNCTION cleanup_old_typing_events()
RETURNS void AS $$
BEGIN
  DELETE FROM typing_events WHERE created_at < now() - interval '10 seconds';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
