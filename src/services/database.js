import { createClient } from "@supabase/supabase-js";

let adminClient;

export function getAdminClient() {
  if (adminClient) return adminClient;
  const url = process.env.SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) {
    throw new Error("Set SUPABASE_URL and SUPABASE_SECRET_KEY in the hosting environment.");
  }
  adminClient = createClient(url, secret, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: { "X-Client-Info": "phantom-mdbot-server/1.0.0" },
    },
  });
  return adminClient;
}

export async function verifyAccessToken(token) {
  if (!token || typeof token !== "string" || token.length > 5000) return null;
  const { data, error } = await getAdminClient().auth.getUser(token);
  if (error || !data?.user?.id) return null;
  return data.user;
}
