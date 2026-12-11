import cloudfront from "@/assets/cloud-icons/aws-cloudfront.svg?raw";
import loadBalancer from "@/assets/cloud-icons/aws-load-balancer.svg?raw";
import fargate from "@/assets/cloud-icons/aws-fargate.svg?raw";
import rds from "@/assets/cloud-icons/aws-rds.svg?raw";
import elasticache from "@/assets/cloud-icons/aws-elasticache.svg?raw";
import awsWaf from "@/assets/cloud-icons/aws-waf.svg?raw";
import frontDoor from "@/assets/cloud-icons/azure-front-door.svg?raw";
import gateway from "@/assets/cloud-icons/azure-application-gateway.svg?raw";
import appService from "@/assets/cloud-icons/azure-app-service.svg?raw";
import postgresql from "@/assets/cloud-icons/azure-postgresql.svg?raw";
import redis from "@/assets/cloud-icons/azure-redis.svg?raw";
import azureWaf from "@/assets/cloud-icons/azure-waf.svg?raw";
import type { Provider, ServiceIcons } from "@/lib/demo";
import type { ServiceDetails } from "./service-details";
import { officialIcon } from "./official-cloud-icons.ts";
export { officialIcon } from "./official-cloud-icons.ts";

// Inline the original SVG bytes so downloads are self-contained and work offline.
const dataUri = (svg: string) =>
  `data:image/svg+xml;base64,${btoa(String.fromCharCode(...new TextEncoder().encode(svg)))}`;
const externalIcon = dataUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="3" y="3" width="42" height="42" rx="8" fill="#f0edf9"/><circle cx="24" cy="18" r="6" fill="#7560cf"/><path d="M13 37v-4a11 11 0 0 1 22 0v4" fill="#7560cf"/></svg>');
export const serviceIcon = (provider: Provider, service: ServiceDetails) => service.customService?.iconDataUrl || (service.cloudIcon === undefined ? serviceIcons[provider][service.icon] : service.cloudIcon ? officialIcon(service.cloudIcon) : externalIcon);
export const serviceIcons: Record<Provider, ServiceIcons> = {
  AWS: {
    resolve: officialIcon,
    edge: dataUri(cloudfront),
    gateway: dataUri(loadBalancer),
    app: dataUri(fargate),
    database: dataUri(rds),
    cache: dataUri(elasticache),
    firewall: dataUri(awsWaf),
  },
  Azure: {
    resolve: officialIcon,
    edge: dataUri(frontDoor),
    gateway: dataUri(gateway),
    app: dataUri(appService),
    database: dataUri(postgresql),
    cache: dataUri(redis),
    firewall: dataUri(azureWaf),
  },
};
