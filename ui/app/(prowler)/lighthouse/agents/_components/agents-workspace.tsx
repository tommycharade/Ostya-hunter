"use client";

import {
  BotMessageSquare,
  ChartNoAxesCombined,
  ScanSearch,
  Shield,
  Wrench,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/app/(prowler)/lighthouse/_components/ai-elements/conversation";
import { MessageBubble } from "@/app/(prowler)/lighthouse/_components/chat/message-bubble";
import {
  LIGHTHOUSE_V2_MESSAGE_ROLE,
  LIGHTHOUSE_V2_PART_TYPE,
  type LighthouseV2Message,
} from "@/app/(prowler)/lighthouse/_types";
import {
  ThreatReviewDrawer,
  type ThreatReviewContext,
} from "@/components/architecture/threat-review-drawer";
import { Badge } from "@/components/shadcn/badge/badge";
import { Button } from "@/components/shadcn/button/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/shadcn/card/card";
import { Switch } from "@/components/shadcn/switch/switch";
import {
  AGENT_DRAWER,
  activeAgentDrawer,
  navigateAgentDrawer,
} from "@/lib/architecture/agent-drawer";
import type { CostConnection, CostJob } from "@/lib/architecture/cloud-cost";
import type {
  RemediationInput,
  RemediationJob,
} from "@/lib/architecture/remediation";

import { AGENT_DETAILS, AGENT_ID, type AgentId } from "../_lib/agent-routing";
import { useAgentSettings } from "../_lib/use-agent-settings";

import { AgentComposer } from "./agent-composer";
import { CloudCostDrawer } from "./cloud-cost-drawer";
import { RemediationDrawer } from "./remediation-drawer";

const AGENT_ICONS = {
  [AGENT_ID.THREAT_MODELLER]: Shield,
  [AGENT_ID.REMEDIATION_ENGINEER]: Wrench,
  [AGENT_ID.CLOUD_COST_ANALYST]: ChartNoAxesCombined,
  [AGENT_ID.INCIDENT_INVESTIGATOR]: ScanSearch,
};

interface PreviewTurn {
  message: LighthouseV2Message;
  recipients: AgentId[];
  costMention: boolean;
}

export function AgentsWorkspace({
  preferenceScope,
  reviewContext,
  canStartReview,
  openReview,
  remediationInput,
  remediationIssue,
  proposal,
  proposalHistory,
  costConnections = null,
  costJob = null,
  costHistory = [],
}: {
  preferenceScope: string | null;
  reviewContext?: ThreatReviewContext;
  canStartReview?: boolean;
  openReview?: boolean;
  remediationInput: RemediationInput | null;
  remediationIssue?: string;
  proposal: RemediationJob | null;
  proposalHistory: RemediationJob[];
  costConnections?: CostConnection[] | null;
  costJob?: CostJob | null;
  costHistory?: CostJob[];
}) {
  const { disabled, setAgentEnabled } = useAgentSettings(preferenceScope);
  const [turns, setTurns] = useState<PreviewTurn[]>([]);
  const agents = Object.values(AGENT_ID);
  const drawer = activeAgentDrawer(useSearchParams(), openReview);
  const canOpenRemediation = Boolean(
    remediationInput || remediationIssue || proposal,
  );
  const remediationEnabled = !disabled.includes(AGENT_ID.REMEDIATION_ENGINEER);
  const costEnabled = !disabled.includes(AGENT_ID.CLOUD_COST_ANALYST);
  const threatEnabled = !disabled.includes(AGENT_ID.THREAT_MODELLER);

  function addPreviewMessage(text: string, recipients: AgentId[]) {
    const costMention =
      costEnabled &&
      recipients.includes(AGENT_ID.CLOUD_COST_ANALYST) &&
      /(?:^|\s)@cloud-cost-analyst(?![a-z0-9_-])/i.test(text);
    if (costMention) {
      navigateAgentDrawer(AGENT_DRAWER.COST_ANALYST);
    } else if (
      remediationEnabled &&
      (remediationInput || remediationIssue) &&
      recipients.includes(AGENT_ID.REMEDIATION_ENGINEER) &&
      /(?:^|\s)@remediation-engineer(?![a-z0-9_-])/i.test(text)
    ) {
      navigateAgentDrawer(AGENT_DRAWER.REMEDIATION);
    } else if (
      reviewContext &&
      canStartReview &&
      recipients.includes(AGENT_ID.THREAT_MODELLER) &&
      /(?:^|\s)@threat-modeller(?![a-z0-9_-])/i.test(text)
    ) {
      navigateAgentDrawer(AGENT_DRAWER.THREAT_REVIEW);
    }
    const insertedAt = new Date().toISOString();
    setTurns((previous) => {
      const id = "preview-turn-" + (previous.length + 1);
      return [
        ...previous,
        {
          recipients,
          costMention,
          message: {
            id,
            role: LIGHTHOUSE_V2_MESSAGE_ROLE.USER,
            model: null,
            tokenUsage: null,
            insertedAt,
            parts: [
              {
                id: id + "-text",
                type: LIGHTHOUSE_V2_PART_TYPE.TEXT,
                content: text,
                toolCallOutcome: null,
                insertedAt,
                updatedAt: null,
              },
            ],
          },
        },
      ];
    });
  }

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_19rem] lg:gap-5">
      <Card
        role="region"
        aria-labelledby="agent-chat-title"
        variant="base"
        padding="none"
        className="h-[min(38rem,calc(100dvh-7rem))] min-h-[27rem] min-w-0 gap-0 overflow-hidden lg:h-[calc(100dvh-8rem)] lg:min-h-[32rem]"
      >
        <CardHeader className="border-border-neutral-secondary [container-type:normal] shrink-0 gap-1 border-b px-4 py-4 sm:px-6">
          <h2
            id="agent-chat-title"
            className="text-text-neutral-primary text-base font-semibold"
          >
            Agent chat
          </h2>
          <CardDescription>
            {remediationInput
              ? "Mention an agent to review a design or prepare a patch."
              : canStartReview
                ? "Mention Threat Modeller to review a saved design."
                : costConnections?.length
                  ? "Mention Cloud Cost Analyst to compare AWS account costs."
                  : "Agent replies will appear here once the agents are connected."}
          </CardDescription>
          <CardAction>
            <Badge variant="lighthouse">Preview</Badge>
          </CardAction>
          <Button
            variant="link"
            size="link-xs"
            asChild
            className="mt-1 w-fit lg:hidden"
          >
            <a href="#available-agents">Manage agents</a>
          </Button>
        </CardHeader>
        <CardContent className="flex min-h-0 flex-1">
          <Conversation aria-label="Agent conversation" initial="instant">
            <ConversationContent className="mx-auto min-h-full max-w-4xl gap-5 px-4 py-5 sm:px-6">
              {turns.length === 0 ? (
                <ConversationEmptyState
                  className="min-h-full flex-1 p-2 sm:p-5"
                  icon={
                    <BotMessageSquare
                      aria-hidden="true"
                      className="text-text-lighthouse size-8"
                    />
                  }
                  title="Start a conversation"
                  description="Message all enabled agents, or type @ to mention a specific agent."
                />
              ) : (
                turns.map(({ message, recipients, costMention }) => (
                  <div
                    key={message.id}
                    className="flex min-w-0 flex-col gap-1.5"
                  >
                    <p className="text-text-neutral-tertiary self-end pr-8 text-right text-xs">
                      To{" "}
                      {recipients
                        .map((id) => AGENT_DETAILS[id].name)
                        .join(", ")}
                    </p>
                    <MessageBubble message={message} />
                    {costMention && (
                      <div className="border-border-neutral-secondary max-w-sm rounded-lg border p-3">
                        <p className="text-sm font-medium">
                          Cloud Cost Analyst
                        </p>
                        <p className="text-text-neutral-secondary text-sm">
                          Choose an AWS billing account and two closed months to
                          compare.
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant="link"
                          className="px-0"
                          disabled={!costEnabled}
                          onClick={() =>
                            navigateAgentDrawer(AGENT_DRAWER.COST_ANALYST)
                          }
                        >
                          Open cost comparison
                        </Button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </ConversationContent>
            <ConversationScrollButton />
          </Conversation>
        </CardContent>
        <AgentComposer disabled={disabled} onSend={addPreviewMessage} />
      </Card>

      <Card
        id="available-agents"
        role="region"
        aria-labelledby="available-agents-title"
        tabIndex={-1}
        variant="base"
        padding="none"
        className="scroll-mt-24 gap-0"
      >
        <CardHeader className="border-border-neutral-secondary gap-1 border-b px-4 py-4">
          <h2
            id="available-agents-title"
            className="text-text-neutral-primary text-base font-semibold"
          >
            Available agents
          </h2>
          <CardDescription aria-live="polite">
            {agents.length - disabled.length} of {agents.length} enabled
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-border-neutral-secondary divide-y">
            {agents.map((id) => {
              const Icon = AGENT_ICONS[id];
              const agent = AGENT_DETAILS[id];

              return (
                <li key={id} className="flex items-center gap-3 px-4 py-4">
                  <div className="bg-lighthouse-soft text-text-lighthouse flex size-9 shrink-0 items-center justify-center rounded-lg">
                    <Icon aria-hidden="true" className="size-4" />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <label
                      htmlFor={id}
                      className="text-text-neutral-primary cursor-pointer text-sm leading-tight font-medium"
                    >
                      {agent.name}
                    </label>
                    <p
                      id={id + "-description"}
                      className="text-text-neutral-tertiary text-xs leading-snug"
                    >
                      {agent.description}
                    </p>
                  </div>
                  <Switch
                    id={id}
                    aria-describedby={id + "-description"}
                    checked={!disabled.includes(id)}
                    onCheckedChange={(enabled) => setAgentEnabled(id, enabled)}
                  />
                </li>
              );
            })}
          </ul>
          {(costConnections !== null || costJob) && (
            <div className="px-4 py-3">
              <Button
                type="button"
                variant="outline"
                disabled={!costEnabled && !costJob}
                onClick={() => navigateAgentDrawer(AGENT_DRAWER.COST_ANALYST)}
              >
                Open Cloud Cost Analyst
              </Button>
            </div>
          )}
          {canOpenRemediation && (
            <div className="px-4 py-3">
              <Button
                type="button"
                variant="outline"
                disabled={!remediationEnabled && !proposal}
                onClick={() => navigateAgentDrawer(AGENT_DRAWER.REMEDIATION)}
              >
                Open Remediation Engineer
              </Button>
            </div>
          )}
          {reviewContext && (canStartReview || reviewContext.job) && (
            <div className="px-4 pb-4">
              <Button
                type="button"
                variant="outline"
                disabled={!threatEnabled && !reviewContext.job}
                onClick={() => navigateAgentDrawer(AGENT_DRAWER.THREAT_REVIEW)}
              >
                {reviewContext.job
                  ? "Open threat review"
                  : "Review a saved design"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
      {canOpenRemediation && (
        <RemediationDrawer
          key={proposal?.id ?? remediationInput?.id}
          input={remediationInput}
          sourceIssue={remediationIssue}
          initialJob={proposal}
          history={proposalHistory}
          open={drawer === AGENT_DRAWER.REMEDIATION}
          onOpenChange={(open) => {
            if (!open) navigateAgentDrawer(null);
          }}
          enabled={remediationEnabled}
        />
      )}
      <CloudCostDrawer
        connections={costConnections}
        initialJob={costJob}
        history={costHistory}
        open={drawer === AGENT_DRAWER.COST_ANALYST}
        enabled={costEnabled}
        onOpenChange={(open) => {
          if (!open) navigateAgentDrawer(null);
        }}
      />
      {reviewContext && (
        <ThreatReviewDrawer
          key={reviewContext.job?.id ?? reviewContext.revision}
          context={reviewContext}
          open={drawer === AGENT_DRAWER.THREAT_REVIEW}
          onOpenChange={(open) => {
            if (!open) navigateAgentDrawer(null);
          }}
          canStart={Boolean(canStartReview && threatEnabled)}
        />
      )}
    </div>
  );
}
