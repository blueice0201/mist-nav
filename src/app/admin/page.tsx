import { generateSiteMetadata } from "../site-metadata";
import { AdminSettings } from "@/components/admin/admin-settings";
import { getSiteSettingsRuntime } from "@/server/site-settings-runtime";

export const dynamic = "force-dynamic";
export async function generateMetadata() { return generateSiteMetadata(); }

export default async function AdminPage() {
  return <AdminSettings initialSettings={await getSiteSettingsRuntime()} />;
}
