/*
 * Публичные параметры клиента Supabase.
 * Здесь допустим только Project URL и publishable/anon key.
 * НИКОГДА не размещайте здесь service_role key или SMTP/Resend API key.
 */
window.MSB_SUPABASE = {
  url: "YOUR_SUPABASE_PROJECT_URL",
  anonKey: "YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY"
};
