/*
  # Fix RLS policies and add profile auto-creation trigger

  1. Security Changes
    - Replace `profiles` SELECT policy from `true` to authenticated users only
    - Add profile auto-creation trigger on auth.users insert
    - Add admin-specific policies for user management
  
  2. New Functions
    - `handle_new_user()`: Automatically creates a profile when a user signs up
    - Sets username from email prefix or raw_user_meta_data

  3. Policy Updates
    - profiles SELECT: authenticated users only (was `true`)
    - Add admin INSERT/UPDATE policies for admin management
*/

-- Drop the overly permissive profile SELECT policy
DROP POLICY IF EXISTS "Anyone can view profiles" ON profiles;

-- Replace with authenticated-only policy
CREATE POLICY "Authenticated users can view profiles"
  ON profiles FOR SELECT
  TO authenticated
  USING (true);

-- Allow users to insert their own profile (for the trigger)
CREATE POLICY "Users can insert own profile"
  ON profiles FOR INSERT
  WITH CHECK (auth.uid() = id);

-- Auto-create profile on signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, username)
  VALUES (
    NEW.id,
    COALESCE(
      NEW.raw_user_meta_data->>'username',
      split_part(NEW.email, '@', 1),
      'user_' || substr(NEW.id::text, 1, 8)
    )
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Drop existing trigger if any
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

-- Create trigger
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Add admin policy for managing users (disable/promote)
CREATE POLICY "Admins can update any profile"
  ON profiles FOR UPDATE
  TO authenticated
  USING (
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND is_admin = true)
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND is_admin = true)
  );

-- Add admin policy for deleting rooms
CREATE POLICY "Admins can delete any room"
  ON rooms FOR DELETE
  TO authenticated
  USING (
    EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND is_admin = true)
  );

-- Allow room owners to update rooms
CREATE POLICY "Room owners can update rooms"
  ON rooms FOR UPDATE
  TO authenticated
  USING (auth.uid() = owner_id);
