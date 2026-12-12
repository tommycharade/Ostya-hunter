import { BotMessageSquare } from "lucide-react";

import {
  listCostComparisons,
  listCostConnections,
  readCostComparison,
} from "@/actions/architecture/cloud-cost";
import {
  getDesignHistory,
  getEditableDesign,
  listEditableDesigns,
} from "@/actions/architecture/designs";
import {
  getRemediationInput,
  listRemediationJobs,
  readRemediationJob,
} from "@/actions/architecture/remediation";
import {
  listThreatReviews,
  readThreatReview,
  threatAvailability,
} from "@/actions/architecture/threat-reviews";
import { auth } from "@/auth.config";
import type { ThreatReviewContext } from "@/components/architecture/threat-review-drawer";
import { ContentLayout } from "@/components/shadcn/content-layout";

import { OrganisationBoundary } from "./_components/organisation-boundary";
import { AgentsWorkspace } from "./_components/agents-workspace";

export default async function LighthouseAgentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    design?: string;
    revision?: string;
    review?: string;
    proposal?: string;
    finding?: string;
    cost?: string;
  }>;
}) {
  const [session, query, availability, remediation, billing] =
    await Promise.all([
      auth(),
      searchParams,
      threatAvailability(),
      searchParams.then(({ finding }) => getRemediationInput(finding)),
      listCostConnections(),
    ]);
  const costConnections = billing === "expired" ? null : billing;
  const { input: remediationInput, sourceIssue: remediationIssue } =
    remediation;
  const preferenceScope =
    session?.tenantId && session.userId
      ? session.tenantId + ":" + session.userId
      : null;
  const [job, proposal, proposalHistory, costJob, costHistory] =
    await Promise.all([
      query.review ? readThreatReview(query.review) : null,
      query.proposal ? readRemediationJob(query.proposal) : null,
      remediationInput
        ? listRemediationJobs(remediationInput.attributes.design_id)
        : [],
      query.cost ? readCostComparison(query.cost) : null,
      costConnections ? listCostComparisons() : [],
    ]);
  const linkedCost = costJob?.id === query.cost ? costJob : null;
  const selected = job?.attributes.design_id ?? query.design ?? "";
  let reviewContext: ThreatReviewContext | undefined;
  if (availability.available || job) {
    const [page, pinned, history, reviews] = await Promise.all([
      availability.canStart ? listEditableDesigns(1) : null,
      selected ? getEditableDesign(selected) : null,
      selected ? getDesignHistory(selected) : [],
      selected ? listThreatReviews(selected) : [],
    ]);
    const choices = page?.designs ?? [];
    if (pinned && !choices.some((item) => item.id === pinned.id))
      choices.unshift(pinned);
    const revision = job?.attributes.revision_id ?? query.revision;
    reviewContext = {
      designs: choices
        .filter(
          ({ attributes }) =>
            attributes.current_revision.payload.graph.cloud === "aws",
        )
        .map(({ id, attributes }) => ({
          id,
          name: attributes.current_revision.payload.name,
        })),
      design: pinned?.id ?? "",
      revision: history.some(({ id }) => id === revision)
        ? (revision ?? "")
        : (history[0]?.id ?? ""),
      revisions: history.map(({ id, attributes }) => ({
        id,
        number: attributes.number,
      })),
      reviews,
      job,
    };
  }

  return (
    <ContentLayout
      title="Agents"
      icon={<BotMessageSquare size={24} aria-hidden="true" />}
    >
      <OrganisationBoundary scope={preferenceScope}>
        <AgentsWorkspace
          key={preferenceScope}
          preferenceScope={preferenceScope}
          reviewContext={reviewContext}
          canStartReview={availability.canStart}
          openReview={Boolean(job || reviewContext?.revision)}
          remediationInput={remediationInput}
          remediationIssue={remediationIssue}
          proposal={proposal}
          proposalHistory={proposalHistory}
          costConnections={costConnections}
          billingSessionExpired={billing === "expired"}
          costJob={linkedCost}
          costLinkUnavailable={Boolean(query.cost && !linkedCost)}
          costHistory={costHistory ?? []}
        />
      </OrganisationBoundary>
    </ContentLayout>
  );
}
