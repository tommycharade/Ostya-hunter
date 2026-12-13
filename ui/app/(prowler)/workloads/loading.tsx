import { Skeleton } from "@/components/shadcn";
export default function Loading() {
  return (
    <div role="status" className="grid gap-4 py-4 pr-6">
      <span className="sr-only">Loading workloads…</span>
      <Skeleton className="h-12 w-64" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-96 w-full" />
    </div>
  );
}
