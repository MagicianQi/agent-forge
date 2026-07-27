import { launchTestServer } from "./test-server.js";

const port = Number(process.env.E2E_PORT ?? 4318);
const server = await launchTestServer({ port });
console.log(`E2E test server listening at ${server.baseURL}`);

const shutdown = async () => {
  await server.close();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
