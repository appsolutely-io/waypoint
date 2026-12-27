import { createServer } from "node:http";
import { createChatHandler } from "./server.mjs";

const service = createChatHandler();
const server = createServer((req, res) => {
  void service.handle(req, res);
});
const close = async () => {
  await service.close();
  server.close();
  server.closeAllConnections();
};
process.once("SIGINT", close);
process.once("SIGTERM", close);
server.listen(Number(process.env.PORT?.trim() || 3001), "127.0.0.1", () =>
  console.log(`Chat server: http://127.0.0.1:${server.address().port}`),
);
