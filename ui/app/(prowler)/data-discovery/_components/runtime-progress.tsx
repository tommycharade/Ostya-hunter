import { ExternalLink } from "lucide-react";

import { date } from "../_lib/assessment";
import type { Source } from "../_lib/schema";

type Scope = Source["attributes"]["scope"];

const headings = {
  creating: "Preparing the scanner",
  failed: "Scanner setup needs attention",
  retiring: "Stopping the scanner",
  remove_reader: "Check the customer role",
  reader_present: "The customer role still exists",
  session_wait: "Waiting for AWS sessions to expire",
  verified: "Role removal verified",
};

export function RuntimeProgress({
  scope,
  connect,
}: {
  scope: Scope;
  connect: boolean;
}) {
  const progress = scope.transition;
  if (!progress) return null;
  const { state, stack, after } = progress;
  const customer = state === "remove_reader" || state === "reader_present";
  const canRemove =
    customer && connect && stack && scope.region === "eu-west-2";
  return (
    <div
      className="bg-bg-neutral-secondary flex min-w-0 basis-full flex-col items-start gap-2 rounded-lg p-4 text-sm"
      role="status"
    >
      <strong>{headings[state]}</strong>
      {state === "creating" && (
        <p>
          Hunter will check the platform stack before you can connect the AWS
          role. Refresh Sources to see progress.
        </p>
      )}
      {state === "failed" && (
        <p>
          Access is disabled. Ask the platform administrator to review stack
          creation before retrying.
        </p>
      )}
      {state === "retiring" && (
        <p>
          New scans are blocked. Hunter is waiting for confirmation that active
          tasks and the platform worker have stopped.
        </p>
      )}
      {customer &&
        (canRemove ? (
          <>
            <p>
              In AWS account {scope.account} in London, check the CloudFormation
              stack below. Ask your AWS administrator to verify its ContentRole
              output and remove only this connection’s stack if it still exists.
            </p>
            <code className="max-w-full text-xs break-all">{stack}</code>
            <a
              className="inline-flex items-center gap-1 underline underline-offset-4 focus-visible:outline-2"
              href="https://eu-west-2.console.aws.amazon.com/cloudformation/home?region=eu-west-2#/stacks"
              target="_blank"
              rel="noopener noreferrer"
            >
              Open CloudFormation <ExternalLink aria-hidden="true" size={14} />
            </a>
            <p className="text-text-neutral-secondary">
              If the stack is already gone, wait for the independent role check.
              Refresh Sources for the latest status.
            </p>
          </>
        ) : (
          <p>
            Ask the original approver and AWS administrator to check the
            customer role. Hunter will wait for independent confirmation of its
            removal.
          </p>
        ))}
      {state === "session_wait" && after && (
        <p>
          The first role check passed. Hunter can confirm disconnection after a
          second check at or after {date(after)}. Scans stay disabled.
        </p>
      )}
      {state === "verified" && (
        <p>
          The platform worker and customer role have been checked. A new
          connection requires a fresh approval.
        </p>
      )}
    </div>
  );
}
