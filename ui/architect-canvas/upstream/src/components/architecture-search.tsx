import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { serviceIcon } from "@/lib/cloud-icons";
import { searchServices } from "@/lib/service-search";
import type { Provider } from "@/lib/demo";
import type { ServiceDetails, ServiceId } from "@/lib/service-details";

export function ArchitectureSearch({
  services,
  provider,
  revision,
  ready,
  onSelect,
  onOpenChange,
}: {
  services: ServiceDetails[];
  provider: Provider;
  revision: number;
  ready: boolean;
  onSelect: (id: ServiceId) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const results = searchServices(services, query);
  const updateOpen = (next: boolean) => {
    setOpen(next);
    onOpenChange(next);
  };
  useEffect(() => () => onOpenChange(false), [onOpenChange]);
  return (
    <Command
      className="architecture-search h-auto overflow-visible p-0"
      label="Find a service"
      shouldFilter={false}
      loop
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node))
          updateOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          updateOpen(false);
        }
        if (!open && event.key === "Enter") event.preventDefault();
        if (event.key === "ArrowDown" || event.key === "ArrowUp")
          updateOpen(true);
      }}
    >
      <CommandInput
        asChild
        value={query}
        onValueChange={(value) => {
          setQuery(value);
          updateOpen(true);
        }}
        trailing={
          query && (
            <InputGroupButton
              size="icon-xs"
              variant="ghost"
              aria-label="Clear service search"
              onClick={() => {
                setQuery("");
                updateOpen(true);
                input.current?.focus();
              }}
            >
              <X aria-hidden="true" />
            </InputGroupButton>
          )
        }
      >
        <InputGroupInput
          ref={input}
          aria-expanded={open}
          aria-label="Find a service"
          name="architecture-service-search"
          maxLength={160}
          placeholder={ready ? "Find a service…" : "Preparing services…"}
          disabled={!ready}
          onFocus={() => updateOpen(true)}
        />
      </CommandInput>
      <CommandList
        className="architecture-search-results"
        label={`Services in architecture v${revision}`}
        hidden={!open}
        onMouseDown={(event) => event.preventDefault()}
      >
        {open && (
          <>
            <CommandEmpty>
              No services found. Try a name, role or zone.
            </CommandEmpty>
            <CommandGroup
              heading={`Services in v${revision} · ${results.length}`}
            >
              {results.map((service) => (
                <CommandItem
                  key={service.id}
                  value={service.id}
                  onSelect={() => {
                    updateOpen(false);
                    setQuery("");
                    onSelect(service.id);
                  }}
                >
                  <img
                    src={serviceIcon(provider, service)}
                    alt=""
                    width={28}
                    height={28}
                  />
                  <span className="architecture-search-result-text">
                    <strong>{service.name}</strong>
                    <small>
                      {service.instance} · {service.layer}
                    </small>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
            {results.length > 0 && (
              <p className="architecture-search-hint">
                ↑↓ to browse · Enter to inspect
              </p>
            )}
          </>
        )}
      </CommandList>
      <span className="sr-only" role="status">
        {open &&
          `${results.length} services found in architecture v${revision}.`}
      </span>
    </Command>
  );
}
