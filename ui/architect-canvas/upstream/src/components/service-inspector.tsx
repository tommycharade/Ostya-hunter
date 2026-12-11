import { useEffect, useRef } from "react";
import { ArrowUpRight, MessageSquare, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { serviceIcon } from "@/lib/cloud-icons";
import type { Project, Revision } from "@/lib/demo";
import type { ServiceDetails } from "@/lib/service-details";

export function ServiceInspector({
  service,
  project,
  revision,
  historical,
  pending,
  onClose,
  onExplain,
  onChange,
  onLatest,
}: {
  service: ServiceDetails;
  project: Project;
  revision: Revision;
  historical: boolean;
  pending: boolean;
  onClose: () => void;
  onExplain: () => void;
  onChange: () => void;
  onLatest: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [service.id]);
  return (
    <aside
      id="service-details"
      className="service-inspector"
      aria-label="Service details"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="service-inspector-heading">
        <img
          src={serviceIcon(project.provider, service)}
          alt=""
          width={36}
          height={36}
        />
        <div>
          <span>
            {service.layer} <span aria-hidden="true">·</span> v{revision.number}
          </span>
          <h3 ref={heading} tabIndex={-1}>
            {service.name}
          </h3>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Close service details"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div
        className="service-inspector-body"
        tabIndex={0}
        role="region"
        aria-label="Service information"
      >
        <Badge variant="outline">{service.instance}</Badge>
        <p>{service.description}</p>
        {service.customService && <div className="custom-service-context"><Badge variant="outline">Custom service · v{service.customService.version}</Badge><p>{service.customService.description}</p><dl>{[["Protocol",service.customService.protocol],["Endpoint",service.customService.endpoint],["Authentication",service.customService.authentication],["Connection notes",service.customService.connectionNotes]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value||"Not specified"}</dd></div>)}</dl><p className="service-review-note">Connection details are design context. Connectivity and authorization are not verified.</p></div>}
        <dl>
          <div>
            <dt>Location</dt>
            <dd>
              {service.location || (service.customService ? "Existing external service · confirm its location" : <>{project.provider} · {service.layer === "Edge" ? "Global edge" : project.region}</>)}
            </dd>
          </div>
          {service.planned && <div><dt>Design status</dt><dd>Planned</dd></div>}
          {service.designNotes?.length ? <div>
            <dt>Design notes</dt>
            <dd><ul className="list-disc space-y-1 pl-4">
              {service.designNotes.map((note, index) => <li key={index}>{note}</li>)}
            </ul></dd>
          </div> : null}
          <div>
            <dt>Connected flow</dt>
            <dd>{service.connections}</dd>
          </div>
        </dl>
        <p className="service-review-note">{service.review}</p>
        {historical && (
          <p className="service-history-note">
            Earlier revision.{" "}
            <button onClick={onLatest}>
              Return to latest to make changes.
            </button>
          </p>
        )}
      </div>
      <div className="service-inspector-actions">
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={onExplain}
        >
          <MessageSquare aria-hidden="true" />
          Explain service
        </Button>
        <Button size="sm" disabled={pending || historical} onClick={onChange}>
          Ask for a change
          <ArrowUpRight aria-hidden="true" />
        </Button>
        <span>Continues with your Codex architect.</span>
      </div>
    </aside>
  );
}
