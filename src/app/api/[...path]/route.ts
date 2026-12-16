import { NextRequest } from "next/server";


export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ path: string[] }> };

async function dispatch(request: NextRequest, context: RouteContext) {
  if (process.env.MIST_DEPLOY_TARGET === "cloudflare") {
    const { handleCloudflare } = await import("./route-cloudflare");
    return handleCloudflare(request, context);
  }
  const { handleNode } = await import("./route-node");
  return handleNode(request, context);
}

export const GET = dispatch;
export const POST = dispatch;
export const PUT = dispatch;
export const PATCH = dispatch;
export const DELETE = dispatch;

