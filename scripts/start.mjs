import { resolve } from "node:path";
process.env.DATABASE_PATH = resolve(process.env.DATABASE_PATH || "data/mist.db");
if (process.env.ATTACHMENTS_PATH) process.env.ATTACHMENTS_PATH = resolve(process.env.ATTACHMENTS_PATH);
process.env.HOSTNAME = process.env.BIND_HOST || "0.0.0.0";
await import("../.next/standalone/server.js");
