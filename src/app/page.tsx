import { generateSiteMetadata } from "./site-metadata";
import { Dashboard } from "@/components/vault/dashboard";
import { getSiteSettingsRuntime } from "@/server/site-settings-runtime";
import { cookies } from "next/headers";
import { HITOKOTO_COOKIE } from "@/lib/hitokoto";
import { getRandomHitokoto } from "@/server/hitokoto";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return generateSiteMetadata(); }
export default async function Home() {
  const previous = (await cookies()).get(HITOKOTO_COOKIE)?.value;
  return <Dashboard settings={await getSiteSettingsRuntime()} hitokoto={getRandomHitokoto(previous)} />;
}
