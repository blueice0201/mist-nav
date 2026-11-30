import nextWorker from "../.open-next/worker.js";
import { runCloudflareMonitors } from "../src/server/cloudflare/monitor-tasks.ts";

const worker = {
  fetch(request, env, ctx) {
    return nextWorker.fetch(request, env, ctx);
  },
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(runCloudflareMonitors(env).then((results) => {
      console.log(JSON.stringify({ target: "cloudflare", results }));
    }));
  },
};

export default worker;
