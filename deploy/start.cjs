// Startup file registered in cPanel "Setup Node.js App" (Node 24, URL resource-manager.qu.acm.org/api).
// It stays put; each start loads whatever release `current` points at.
process.loadEnvFile('/home/quhosting/apps/resource-manager/shared/.env');
// The app is ESM ("type": "module"), so it's loaded with dynamic import().
import('/home/quhosting/apps/resource-manager/current/server/server.js').catch((err) => {
  console.error(err);
  process.exit(1);
});
