const { createClient } = require('@supabase/supabase-js');
const { supabase: supabaseConfig } = require('./env');

const supabase = createClient(supabaseConfig.url, supabaseConfig.secretKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

module.exports = supabase;
