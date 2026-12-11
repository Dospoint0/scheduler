import { createServer } from 'vite';

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});
try {
  await server.ssrLoadModule('/scripts/check-chat-browser.mts');
} finally {
  await server.close();
}
