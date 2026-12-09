import { loadConfig } from "./config.ts";
import { startServer } from "./server.ts";

const config = loadConfig(process.env);
const server = await startServer(config);
console.log(
  JSON.stringify({
    msg: "twocan signal (node) listening",
    port: server.port,
    turn: config.CLOUDFLARE_TURN_KEY_ID
      ? "cloudflare"
      : config.TURN_SECRET
        ? "coturn"
        : "stun-only",
    origins: config.ALLOWED_ORIGINS.length > 0 ? config.ALLOWED_ORIGINS.length : "any",
  }),
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}
