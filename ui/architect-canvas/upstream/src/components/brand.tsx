import { Cloud } from "lucide-react";
import type { Provider } from "@/lib/demo";

export function BrandMark({ small = false }: { small?: boolean }) {
  return (
    <span
      className={small ? "brand-mark small" : "brand-mark"}
      aria-hidden="true"
    >
      <svg viewBox="0 0 32 32" fill="none">
        <path
          d="M16 3 28 10 16 17 4 10 16 3Z"
          fill="currentColor"
          opacity=".95"
        />
        <path
          d="m4 15 12 7 12-7v6l-12 7-12-7v-6Z"
          fill="currentColor"
          opacity=".65"
        />
      </svg>
    </span>
  );
}
export function CloudMark({
  provider,
  label = false,
}: {
  provider: Provider;
  label?: boolean;
}) {
  return (
    <span className={`cloud-mark ${provider.toLowerCase()}`}>
      <Cloud aria-hidden="true" />
      {label && <span>{provider}</span>}
    </span>
  );
}
