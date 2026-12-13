export const AGENT_DRAWER = {
  THREAT_REVIEW: "review",
  REMEDIATION: "proposal",
  COST_ANALYST: "cost",
} as const;

type AgentDrawer = (typeof AGENT_DRAWER)[keyof typeof AGENT_DRAWER];

export function activeAgentDrawer(
  query: Pick<URLSearchParams, "has">,
  pinnedReview = false,
) {
  if (query.has(AGENT_DRAWER.THREAT_REVIEW)) return AGENT_DRAWER.THREAT_REVIEW;
  if (query.has(AGENT_DRAWER.REMEDIATION)) return AGENT_DRAWER.REMEDIATION;
  if (query.has(AGENT_DRAWER.COST_ANALYST)) return AGENT_DRAWER.COST_ANALYST;
  return pinnedReview && query.has("design")
    ? AGENT_DRAWER.THREAT_REVIEW
    : null;
}

export function navigateAgentDrawer(
  drawer: AgentDrawer | null,
  jobId?: string,
  openReport = false,
) {
  const url = new URL(window.location.href);
  if (
    jobId &&
    !openReport &&
    activeAgentDrawer(url.searchParams, true) !== drawer
  )
    return;

  for (const param of [...Object.values(AGENT_DRAWER), "design", "revision"]) {
    if (param !== drawer) url.searchParams.delete(param);
  }
  if (drawer) url.searchParams.set(drawer, jobId ?? "");
  if (url.href === window.location.href) return;

  if (drawer && (!jobId || openReport)) {
    window.history.pushState(null, "", url);
  } else {
    window.history.replaceState(null, "", url);
  }
}
