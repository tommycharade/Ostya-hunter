"use client";

import { useState, useSyncExternalStore } from "react";

import { type AgentId, readDisabledAgents } from "./agent-routing";

const AGENT_SETTINGS_EVENT = "ostya:lighthouse-agent-settings";

function subscribeFromBrowser(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(AGENT_SETTINGS_EVENT, listener);

  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(AGENT_SETTINGS_EVENT, listener);
  };
}

export function useAgentSettings(scope: string | null) {
  const [temporarySettings, setTemporarySettings] = useState<AgentId[] | null>(
    null,
  );
  const storageKey = scope ? "ostya.lighthouse.agents.v1:" + scope : null;
  const saved = useSyncExternalStore(
    subscribeFromBrowser,
    () => {
      try {
        return storageKey ? window.localStorage.getItem(storageKey) : null;
      } catch {
        return null;
      }
    },
    () => null,
  );
  const disabled = temporarySettings ?? readDisabledAgents(saved);

  function setAgentEnabled(id: AgentId, enabled: boolean) {
    const next = enabled
      ? disabled.filter((agent) => agent !== id)
      : Array.from(new Set([...disabled, id]));

    if (storageKey) {
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
        setTemporarySettings(null);
        window.dispatchEvent(new Event(AGENT_SETTINGS_EVENT));
        return;
      } catch {
        // Preferences still work for this visit if browser storage is blocked.
      }
    }
    setTemporarySettings(next);
  }

  return { disabled, setAgentEnabled };
}
