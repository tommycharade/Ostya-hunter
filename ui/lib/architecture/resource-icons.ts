import type azureIcons from "./assets/azure-icons.json";

export const azureIconByType: Record<string, keyof typeof azureIcons> = {
  "microsoft.apimanagement/service": "azure-api-management",
  "microsoft.containerservice/managed-cluster": "azure-aks",
  "microsoft.eventgrid/topic": "azure-event-grid",
  "microsoft.keyvault/vault": "azure-key-vault",
  "microsoft.network/application-gateway": "azure-application-gateway",
  "microsoft.network/private-endpoint": "azure-private-link",
  "microsoft.network/subnet": "azure-virtual-network",
  "microsoft.network/vnet": "azure-virtual-network",
  "microsoft.servicebus/namespace": "azure-service-bus",
  "microsoft.storage/storage-account": "azure-storage",
  "microsoft.web/function-app": "azure-functions",
  "microsoft.web/web-app": "azure-app-service",
};
