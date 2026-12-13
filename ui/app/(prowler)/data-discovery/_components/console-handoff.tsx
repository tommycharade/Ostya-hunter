"use client";

import { Download, ExternalLink } from "lucide-react";
import { useId, useState, useTransition } from "react";

import { Button, Field, FieldLabel, Input } from "@/components/shadcn";

import { date } from "../_lib/assessment";
import type { ConsoleReview, SetupActions } from "../_lib/setup";

interface Props extends Pick<SetupActions, "begin" | "finish"> {
  source: string;
  runtime: string;
  done: () => void;
}

function download(review: ConsoleReview) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([review.template], { type: "application/json" }),
  );
  link.href = url;
  link.download = review.stack + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function focusHeading(node: HTMLHeadingElement | null) {
  node?.focus();
}

export function ConsoleHandoff({
  source,
  runtime,
  begin,
  finish,
  done,
}: Props) {
  const [review, setReview] = useState<ConsoleReview>();
  const [role, setRole] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const id = useId();
  function open() {
    setError("");
    start(async () => {
      const response = await begin(source, runtime).catch(() => null);
      if (
        !response ||
        response.runtime !== runtime ||
        response.source !== source
      ) {
        setReview(undefined);
        setError(
          "Setup unavailable. Refresh Sources and check the selected organisation.",
        );
        return;
      }
      setReview(response);
    });
  }
  return (
    <div className="min-w-0 basis-full text-sm" aria-busy={pending}>
      {!review ? (
        <Button size="sm" disabled={pending} onClick={open}>
          {pending ? "Preparing…" : "Set up in AWS"}
        </Button>
      ) : (
        <section
          aria-label="AWS setup"
          className="border-border-neutral-secondary bg-bg-neutral-secondary flex flex-col gap-4 rounded-lg border p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3
                className="font-semibold focus-visible:outline-2"
                tabIndex={-1}
                ref={focusHeading}
              >
                Connect the approved AWS role
              </h3>
              <p className="text-text-neutral-secondary">
                Account {review.account} · London ({review.region})
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => {
                setRole("");
                setReview(undefined);
                setError("");
              }}
            >
              Close setup
            </Button>
          </div>
          <ol className="grid min-w-0 gap-5 md:grid-cols-2">
            <li className="flex min-w-0 flex-col items-start gap-2">
              <h4 className="font-medium">1. Download the approved template</h4>
              <p>
                Keep the file private. It contains the role trust details and
                approved scope. Delete the local copy after setup.
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => download(review)}
              >
                <Download aria-hidden="true" size={16} />
                Download template
              </Button>
            </li>
            <li className="flex min-w-0 flex-col items-start gap-2">
              <h4 className="font-medium">2. Create the stack in AWS</h4>
              <p>
                Check the account, select Upload a template file and use this
                stack name.
              </p>
              <code className="text-xs break-all">{review.stack}</code>
              <p>
                Review the named IAM role before creating it. AWS may create an
                S3 bucket to store the template. Storage charges may apply.
              </p>
              <a
                className="inline-flex items-center gap-1 underline underline-offset-4 focus-visible:outline-2"
                href="https://eu-west-2.console.aws.amazon.com/cloudformation/home?region=eu-west-2#/stacks/create/template"
                target="_blank"
                rel="noopener noreferrer"
              >
                Open CloudFormation{" "}
                <ExternalLink aria-hidden="true" size={14} />
              </a>
            </li>
          </ol>
          <form
            className="border-border-neutral-secondary flex min-w-0 flex-col gap-3 border-t pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (pending || !role.trim()) return;
              setError("");
              start(async () => {
                if (
                  await finish(
                    source,
                    runtime,
                    review.ticket,
                    role.trim(),
                  ).catch(() => false)
                ) {
                  setRole("");
                  setReview(undefined);
                  done();
                } else
                  setError(
                    "Could not confirm the output. Check the account and role, or renew setup if it expired.",
                  );
              });
            }}
          >
            <h4 className="font-medium">3. Return with the stack output</h4>
            <p>
              When the stack is complete, paste ContentRole from Outputs. If it
              already exists, use that stack. A separate access check is
              required before scanning.
            </p>
            <Field>
              <FieldLabel htmlFor={id}>ContentRole output</FieldLabel>
              <Input
                id={id}
                autoComplete="off"
                placeholder="arn:aws:iam::…"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                required
                maxLength={256}
                disabled={pending}
              />
            </Field>
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" disabled={pending || !role.trim()}>
                Confirm stack output
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={open}
              >
                Renew setup
              </Button>
              <span className="text-text-neutral-secondary text-xs">
                Session expires {date(review.expires)}
              </span>
            </div>
          </form>
        </section>
      )}
      {error && (
        <p role="alert" className="mt-2">
          {error}
        </p>
      )}
    </div>
  );
}
