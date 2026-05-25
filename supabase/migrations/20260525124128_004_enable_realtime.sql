/*
  # Enable Realtime for messages and dms tables

  1. Changes
    - Add `messages` table to supabase_realtime publication
    - Add `dms` table to supabase_realtime publication
  
  2. Purpose
    - Enables real-time message delivery via Supabase Realtime
    - Users see new messages instantly without polling
*/

ALTER PUBLICATION supabase_realtime ADD TABLE messages;
ALTER PUBLICATION supabase_realtime ADD TABLE dms;
