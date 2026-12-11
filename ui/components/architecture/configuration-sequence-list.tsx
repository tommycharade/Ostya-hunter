import type { ConfigurationSequence } from "@/lib/architecture/configuration-sequences";
import type { ArchitectureEvidenceV1 } from "@/lib/architecture/evidence";
import { resourceLabel } from "@/lib/architecture/workloads";

export function ConfigurationSequenceList({
  sequences,
  resources,
  sourceLabels,
}: {
  sequences: ConfigurationSequence[];
  resources: ReadonlyMap<string, ArchitectureEvidenceV1["resources"][number]>;
  sourceLabels: Record<string, string>;
}) {
  if (!sequences.length) return null;
  function label(id: string) {
    const resource = resources.get(id);
    return resource ? resourceLabel(resource) : "Unresolved resource";
  }

  return (
    <section
      aria-labelledby="configuration-sequences"
      className="flex min-w-0 flex-col gap-2"
    >
      <h3 id="configuration-sequences" className="font-semibold">
        Configuration sequences
      </h3>
      {sequences.map((sequence) => (
        <details
          key={sequence.id}
          className="border-border-neutral-secondary min-w-0 rounded-md border px-3 py-2 text-sm"
        >
          <summary className="cursor-pointer font-medium break-words">
            {sequence.title}
          </summary>
          <div className="mt-3 flex flex-col gap-4">
            {sequence.branches.map(({ label: branch, steps }, index) => (
              <section key={`${index}-${branch}`} aria-label={branch}>
                <h4 className="mb-1 font-medium">{branch}</h4>
                <ol className="list-decimal space-y-2 pl-4">
                  {steps.map(({ evidence, caption }) => (
                    <li key={evidence.id} className="break-words">
                      <p>
                        {label(evidence.source)} → {label(evidence.target)}
                      </p>
                      <p className="text-text-neutral-secondary">{caption}</p>
                      {evidence.settings?.maxAttempts !== undefined && (
                        <p className="text-text-neutral-secondary">
                          Max retry attempts {evidence.settings.maxAttempts}
                        </p>
                      )}
                      <p className="text-text-neutral-secondary text-xs">
                        {evidence.evidence
                          .map((id) => sourceLabels[id] ?? id)
                          .join(" · ")}
                      </p>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
            {sequence.gap && (
              <p className="text-text-neutral-secondary">{sequence.gap}</p>
            )}
          </div>
        </details>
      ))}
    </section>
  );
}
