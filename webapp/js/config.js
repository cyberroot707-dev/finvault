// ⚠️ Єдине, що треба змінити: адреса твого Worker у Cloudflare (https, без / в кінці).
// Її покаже команда `npx wrangler deploy`, напр. https://finvault.username.workers.dev
const API_URL = 'https://finvault.cyberroot707.workers.dev';

// Для локального тесту (webapp на localhost + `node worker/dev/server.mjs`)
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);

export const CONFIG = {
  API_URL: LOCAL ? 'http://127.0.0.1:8787' : API_URL,
  LOCAL,
};
