const fs = require('fs');
const path = require('path');

// Store connection list, looked up in this order:
//   1. STORES_JSON env var (the JSON array itself)
//   2. STORES_FILE env var (path to a JSON file)
//   3. /etc/secrets/stores.json (Render "Secret File")
//   4. src/config/stores.json (local machines; git-ignored)
const load = () => {
  if (process.env.STORES_JSON) return JSON.parse(process.env.STORES_JSON);
  const candidates = [
    process.env.STORES_FILE,
    '/etc/secrets/stores.json',
    path.join(__dirname, 'stores.json'),
  ].filter(Boolean);
  const file = candidates.find((f) => fs.existsSync(f));
  if (!file) {
    throw new Error('No store config found. Provide STORES_JSON, STORES_FILE, /etc/secrets/stores.json or src/config/stores.json (see stores.example.json).');
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

const stores = load();
stores.forEach((s, i) => {
  ['name', 'server', 'database', 'user', 'password'].forEach((k) => {
    if (!s[k]) throw new Error(`Store #${i + 1} in store config is missing "${k}"`);
  });
});

module.exports = stores;
