import { Skeleton } from "@/components/shadcn/skeleton/skeleton";
export default function Loading() {
  return (
    <div role="status" className="flex flex-col gap-6 p-6">
      <span className="sr-only">Loading discovery results…</span>
      <Skeleton className="h-14 w-60" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-36 w-full" />
      <Skeleton className="h-80 w-full" />
    </div>
  );
}
