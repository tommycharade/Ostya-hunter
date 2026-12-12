import { ScanSearch } from "lucide-react";

import { auth } from "@/auth.config";
import { ContentLayout } from "@/components/shadcn/content-layout";

import { sources } from "./_actions";
import { Discovery } from "./_components/discovery";

export const metadata = { title: "Data Discovery" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ asset?: string }>;
}) {
  const [{ asset }, session, rows] = await Promise.all([
    searchParams,
    auth(),
    sources(),
  ]);
  const permissions = session?.user?.permissions;
  return (
    <ContentLayout title="Data Discovery" icon={<ScanSearch />}>
      <Discovery
        rows={rows}
        asset={asset}
        manage={!!permissions?.manage_scans}
        connect={!!permissions?.manage_providers}
        review={!!permissions?.manage_account}
      />
    </ContentLayout>
  );
}
