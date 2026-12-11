import type { MouseEvent } from "react";
export { cn } from "cn";
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("") || "U";
export function follow(
  event: MouseEvent<HTMLAnchorElement>,
  action: () => void,
) {
  if (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    event.button === 0
  ) {
    event.preventDefault();
    action();
  }
}
