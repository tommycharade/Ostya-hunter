"use client";

import {
  BotMessageSquare,
  ChartNoAxesCombined,
  ScanSearch,
  Shield,
  Wrench,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import {
  createCostComparison,
  listCostComparisons,
} from "@/actions/architecture/cloud-cost";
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
import {
  costChatAction,
  isBillingQuestion,
  parseCostQuestion,
} from "../_lib/cost-question";
import { useAgentSettings } from "../_lib/use-agent-settings";

import { AgentComposer } from "./agent-composer";
import { CloudCostDrawer } from "./cloud-cost-drawer";
import {
  CostChatAnswer,
  CostHistoryAnswer,
  type CostReply,
  SavedCostAnswer,
} from "./cost-chat-answer";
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
  cost?: CostReply;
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
  billingSessionExpired = false,
  costJob = null,
  costLinkUnavailable = false,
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
  billingSessionExpired?: boolean;
  costJob?: CostJob | null;
  costLinkUnavailable?: boolean;
  costHistory?: CostJob[];
}) {
  const { disabled, setAgentEnabled } = useAgentSettings(preferenceScope);
  const [turns, setTurns] = useState<PreviewTurn[]>([]);
  const agents = Object.values(AGENT_ID);
  const params = useSearchParams();
  const drawer = activeAgentDrawer(params, openReview);
  const chatJobs = turns
    .flatMap((turn) => (turn.cost?.job ? [turn.cost.job] : []))
    .reverse();
  const history = [
    ...chatJobs,
    ...costHistory.filter((row) => !chatJobs.some((job) => job.id === row.id)),
  ].slice(0, 10);
  // Only explicit requests for details or the manual form open the sheet.
  const [costDetails, setCostDetails] = useState<{
    job: CostJob | null;
  } | null>(null);
  useEffect(() => {
    if (!costDetails) return;
    const close = () => setCostDetails(null);
    window.addEventListener("popstate", close);
    return () => window.removeEventListener("popstate", close);
  }, [costDetails]);

  function openCostDetails(job?: CostJob) {
    setCostDetails({ job: job ?? null });
    navigateAgentDrawer(AGENT_DRAWER.COST_ANALYST, job?.id, true);
  }

  function updateReply(id: string, next: CostReply) {
    setTurns((previous) =>
      previous.map((turn) => {
        if (turn.message.id !== id) return turn;
        const job = turn.cost?.job;
        if (
          job &&
          (next.job?.id !== job.id ||
            !["queued", "running"].includes(job.attributes.state))
        )
          return turn;
        return { ...turn, cost: { ...turn.cost, ...next } };
      }),
    );
  }
  const canOpenRemediation = Boolean(
    remediationInput || remediationIssue || proposal,
  );
  const remediationEnabled = !disabled.includes(AGENT_ID.REMEDIATION_ENGINEER);
  const costEnabled = !disabled.includes(AGENT_ID.CLOUD_COST_ANALYST);
  const threatEnabled = !disabled.includes(AGENT_ID.THREAT_MODELLER);

  function addPreviewMessage(text: string, recipients: AgentId[]) {
    const action = costChatAction(text);
    const costMention =
      costEnabled &&
      recipients.includes(AGENT_ID.CLOUD_COST_ANALYST) &&
      (/(?:^|\s)@cloud-cost-analyst(?![a-z0-9_-])/i.test(text) ||
        action !== undefined ||
        isBillingQuestion(text));
    const id = crypto.randomUUID();
    const query =
      costMention && !action && !billingSessionExpired
        ? parseCostQuestion(text, costConnections)
        : undefined;
    let reply: CostReply | undefined;
    if (costMention) {
      if (billingSessionExpired) {
        reply = {
          error: "Your session expired. Sign in again to check AWS costs.",
        };
      } else if (action === "history") {
        reply = { history: null };
      } else if (action === "form") {
        openCostDetails();
      } else if (query) {
        reply = "error" in query ? query : { query };
      }
    } else if (
      remediationEnabled &&
      canOpenRemediation &&
      recipients.includes(AGENT_ID.REMEDIATION_ENGINEER) &&
      /(?:^|\s)@remediation-engineer(?![a-z0-9_-])/i.test(text)
    ) {
      navigateAgentDrawer(AGENT_DRAWER.REMEDIATION);
    } else if (
      threatEnabled &&
      reviewContext &&
      (canStartReview || reviewContext.job) &&
      recipients.includes(AGENT_ID.THREAT_MODELLER) &&
      /(?:^|\s)@threat-modeller(?![a-z0-9_-])/i.test(text)
    ) {
      navigateAgentDrawer(AGENT_DRAWER.THREAT_REVIEW);
    }
    const insertedAt = new Date().toISOString();
    setTurns((previous) => {
      return [
        ...previous,
        {
          recipients,
          cost: reply,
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
    if (reply?.history === null) {
      void listCostComparisons()
        .catch(() => null)
        .then((saved) => {
          updateReply(
            id,
            saved === null || !costConnections
              ? {
                  history: undefined,
                  error:
                    "I couldn’t load saved comparisons. Check your billing access and try again.",
                }
              : {
                  history: saved.filter(({ attributes }) =>
                    costConnections.some(
                      (connection) =>
                        connection.id === attributes.cost_connection_id &&
                        (!attributes.result ||
                          attributes.result.scope.account ===
                            connection.attributes.account),
                    ),
                  ),
                },
          );
        });
    } else if (query && !("error" in query)) {
      const { connection, baseline, comparison, metric } = query;
      void createCostComparison({
        connection,
        baseline,
        comparison,
        metric,
        key: id,
        ...(query.monthToDate ? { monthToDate: true } : {}),
      })
        .then((result) => {
          if (
            result.job &&
            result.job.attributes.cost_connection_id === connection
          )
            updateReply(id, { job: result.job });
          else
            updateReply(id, {
              error: result.error ?? "The comparison could not be verified.",
            });
        })
        .catch(() =>
          updateReply(id, {
            error: "I couldn’t start the comparison. Try again.",
          }),
        );
    }
  }

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_19rem] lg:gap-5">
      <Card
        role="region"
        aria-labelledby="agent-chat-title"
        variant="base"
        padding="none"
        className="h-[calc(100dvh-7rem)] min-h-[27rem] min-w-0 gap-0 overflow-hidden sm:h-[min(38rem,calc(100dvh-7rem))] lg:h-[calc(100dvh-8rem)] lg:min-h-[32rem]"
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
                  ? "Ask about your AWS bill or mention an agent."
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
              {costJob ? (
                <SavedCostAnswer
                  key={costJob.id}
                  initialJob={costJob}
                  connections={costConnections}
                  onDetails={openCostDetails}
                />
              ) : costLinkUnavailable ? (
                <p role="status" className="text-sm">
                  This saved comparison is unavailable. Ask a new question
                  below.
                </p>
              ) : null}
              {!costJob && !costLinkUnavailable && turns.length === 0 ? (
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
                turns.map(({ message, recipients, cost }) => (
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
                    {cost?.history !== undefined ? (
                      <CostHistoryAnswer
                        jobs={cost.history}
                        connections={costConnections}
                        onDetails={openCostDetails}
                      />
                    ) : (
                      cost && (
                        <CostChatAnswer
                          reply={cost}
                          label={
                            costConnections?.find(
                              (item) => item.id === cost.query?.connection,
                            )?.attributes.label ?? "AWS account"
                          }
                          onChange={(job) => updateReply(message.id, { job })}
                          onDetails={openCostDetails}
                        />
                      )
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
        key={costDetails ? (costDetails.job?.id ?? "history") : "closed"}
        initialJob={costDetails?.job ?? null}
        history={history}
        open={Boolean(costDetails) && drawer === AGENT_DRAWER.COST_ANALYST}
        enabled={costEnabled}
        onOpenChange={(open) => {
          if (!open) {
            setCostDetails(null);
            navigateAgentDrawer(null);
          }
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
