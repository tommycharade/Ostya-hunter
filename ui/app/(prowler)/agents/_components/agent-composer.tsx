"use client";

import { ArrowUp, AtSign } from "lucide-react";
import {
  type KeyboardEvent,
  type SubmitEvent,
  useId,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/shadcn/button/button";
import { Field, FieldError, FieldLabel } from "@/components/shadcn/field/field";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/shadcn/popover";
import { Textarea } from "@/components/shadcn/textarea/textarea";
import { cn } from "@/lib/utils";

import {
  AGENT_DETAILS,
  AGENT_ID,
  type AgentId,
  getMentionAtCursor,
  getMentionMatches,
  insertAgentMention,
  resolveAgentTargets,
} from "../_lib/agent-routing";

interface AgentComposerProps {
  disabled: AgentId[];
  onSend: (text: string, recipients: AgentId[]) => void;
}

export function AgentComposer({ disabled, onSend }: AgentComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const fieldId = useId();
  const listId = fieldId + "-mentions";
  const errorId = fieldId + "-error";

  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [triedToSend, setTriedToSend] = useState(false);

  const enabledCount = Object.keys(AGENT_ID).length - disabled.length;
  const mention = getMentionAtCursor(text, cursor);
  const suggestions = mention
    ? getMentionMatches(mention.search, disabled)
    : [];
  const menuOpen = enabledCount > 0 && mention !== null && !dismissed;
  const selectedIndex = Math.min(activeIndex, suggestions.length - 1);
  const selectedId = menuOpen ? suggestions[selectedIndex] : undefined;
  const targets = resolveAgentTargets(text, disabled);
  const names = targets.recipients?.map((id) => AGENT_DETAILS[id].name);
  const disabledNames = targets.disabled?.map((id) => AGENT_DETAILS[id].name);
  const unknownNames = targets.unknown?.map((id) => "@" + id);

  const recipientLabel = !enabledCount
    ? "Enable an agent to start a conversation."
    : disabledNames?.length || unknownNames?.length
      ? "Review the mentions in your message."
      : mention || /(?:^|\s)@[a-z0-9-]+/i.test(text)
        ? "To " + (names?.join(", ") ?? "")
        : "To all enabled agents";
  const validationMessage = triedToSend
    ? [
        disabledNames?.length
          ? "Enable " + disabledNames.join(", ") + " or remove the mention."
          : null,
        unknownNames?.length
          ? "Choose an agent for " +
            unknownNames.join(", ") +
            " or remove the mention."
          : null,
      ]
        .filter(Boolean)
        .join(" ")
    : "";

  function updateDraft(next: string, nextCursor: number) {
    setText(next);
    setCursor(nextCursor);
    setActiveIndex(0);
    setDismissed(false);
    setTriedToSend(false);
  }

  function focusAt(position: number) {
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(position, position);
    });
  }

  function chooseAgent(id: AgentId) {
    if (!mention) return;
    const next = insertAgentMention(text, mention, id);
    updateDraft(next.text, next.cursor);
    focusAt(next.cursor);
  }

  function beginMention() {
    if (mention) {
      setDismissed(false);
      setActiveIndex(0);
      focusAt(cursor);
      return;
    }

    const start = input.current?.selectionStart ?? text.length;
    const end = input.current?.selectionEnd ?? start;
    const before = text.slice(0, start);
    const addition = before.length > 0 && !/\s$/.test(before) ? " @" : "@";
    const nextCursor = before.length + addition.length;
    updateDraft(before + addition + text.slice(end), nextCursor);
    focusAt(nextCursor);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (menuOpen && event.key === "Escape") {
      event.preventDefault();
      setDismissed(true);
    } else if (
      menuOpen &&
      suggestions.length &&
      (event.key === "ArrowDown" || event.key === "ArrowUp")
    ) {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex(
        (selectedIndex + direction + suggestions.length) % suggestions.length,
      );
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (selectedId) {
        chooseAgent(selectedId);
      } else {
        form.current?.requestSubmit();
      }
    }
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!text.trim() || !enabledCount) return;
    if (!targets.recipients?.length) {
      setTriedToSend(true);
      setDismissed(true);
      return;
    }

    onSend(text.trim(), targets.recipients);
    updateDraft("", 0);
    input.current?.focus();
  }

  return (
    <form
      ref={form}
      onSubmit={handleSubmit}
      className="border-border-neutral-secondary bg-bg-neutral-secondary flex flex-col gap-3 border-t px-4 py-4 sm:px-6"
    >
      <p className="text-text-neutral-tertiary text-xs" aria-live="polite">
        {recipientLabel}
      </p>
      <Field data-invalid={Boolean(validationMessage)}>
        <FieldLabel htmlFor={fieldId} className="sr-only">
          Message
        </FieldLabel>
        <Popover
          open={menuOpen}
          onOpenChange={(open) => !open && setDismissed(true)}
        >
          <PopoverAnchor asChild>
            <div>
              <Textarea
                id={fieldId}
                ref={input}
                value={text}
                rows={3}
                disabled={!enabledCount}
                placeholder="Message your agents. Type @ to mention one."
                aria-autocomplete="list"
                aria-controls={menuOpen ? listId : undefined}
                aria-activedescendant={
                  selectedId ? listId + "-" + selectedId : undefined
                }
                aria-invalid={Boolean(validationMessage)}
                aria-describedby={validationMessage ? errorId : undefined}
                onChange={(event) =>
                  updateDraft(
                    event.currentTarget.value,
                    event.currentTarget.selectionStart,
                  )
                }
                onSelect={(event) =>
                  setCursor(event.currentTarget.selectionStart)
                }
                onKeyDown={handleKeyDown}
              />
            </div>
          </PopoverAnchor>
          <PopoverContent
            side="top"
            align="start"
            role="presentation"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (
                event.target instanceof Node &&
                form.current?.contains(event.target)
              ) {
                event.preventDefault();
              }
            }}
          >
            <p className="text-text-neutral-tertiary mb-2 text-xs font-medium">
              Mention an agent
            </p>
            <div
              id={listId}
              role="listbox"
              aria-label="Enabled agents"
              className="flex flex-col gap-1"
            >
              {suggestions.map((id, index) => (
                <button
                  key={id}
                  id={listId + "-" + id}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={id === selectedId}
                  className={cn(
                    "text-text-neutral-primary hover:bg-bg-neutral-secondary w-full rounded-md px-2.5 py-2 text-left text-sm",
                    id === selectedId && "bg-bg-neutral-secondary font-medium",
                  )}
                  onPointerDown={(event) => event.preventDefault()}
                  onPointerEnter={() => setActiveIndex(index)}
                  onClick={() => chooseAgent(id)}
                >
                  {AGENT_DETAILS[id].name}
                </button>
              ))}
            </div>
            {suggestions.length === 0 && (
              <p className="text-text-neutral-tertiary text-sm" role="status">
                No enabled agents match.
              </p>
            )}
          </PopoverContent>
        </Popover>
        {validationMessage && (
          <FieldError id={errorId} role="alert">
            {validationMessage}
          </FieldError>
        )}
      </Field>
      <div className="flex items-center justify-between">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Mention an agent"
          disabled={!enabledCount}
          onClick={beginMention}
        >
          <AtSign aria-hidden="true" />
        </Button>
        <Button type="submit" disabled={!enabledCount || !text.trim()}>
          Send <ArrowUp data-icon="inline-end" aria-hidden="true" />
        </Button>
      </div>
    </form>
  );
}
