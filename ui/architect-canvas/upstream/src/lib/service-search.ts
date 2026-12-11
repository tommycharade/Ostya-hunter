import type { ServiceDetails } from "./service-details.ts";

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export function searchServices(services: ServiceDetails[], query: string) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  return services.filter((service) => {
    const aliases =
      service.cloudIcon !== undefined ? `${service.cloudIcon || "external"} ${service.description}` : service.icon === "database"
        ? "database db postgres postgresql storage"
        : service.icon === "gateway"
          ? "load balancer routing"
          : service.icon === "edge"
            ? "cdn edge entry"
            : service.icon === "app"
              ? "compute application"
              : service.icon === "cache"
                ? "cache caching redis"
                : "firewall waf protection security";
    const text = normalize(
      `${service.name} ${service.instance} ${service.layer} ${aliases}`,
    );
    return terms.every((term) => text.includes(term));
  }).sort((a, b) => {
    const score = (s: ServiceDetails) => terms.filter(t => normalize(`${s.name} ${s.cloudIcon || ""}`).includes(t)).length;
    return score(b) - score(a);
  });
}
