// Modified for Ostya-hunter. See NOTICE.
import {
  Bell,
  Bot,
  BotMessageSquare,
  Code,
  CreditCard,
  Crosshair,
  FileText,
  GitBranch,
  Layers,
  LayoutGrid,
  MessageCircleQuestion,
  Package,
  Radar,
  ScanSearch,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  SquareChartGantt,
  Tag,
  Timer,
  Upload,
  Users,
  Warehouse,
} from "lucide-react";

import { siteConfig } from "@/config/site";
import { LIGHTHOUSE_ROUTE } from "@/lib/lighthouse-routes";
import { isCloud } from "@/lib/shared/env";
import { CLOUD_UPGRADE_FEATURE } from "@/types/cloud-upgrade";
import type { RolePermissionAttributes } from "@/types/users";

import {
  NAVIGATION_ITEM_KIND,
  NAVIGATION_PERMISSION,
  type NavigationChild,
  type NavigationItem,
  type NavigationSection,
} from "./types";

interface NavigationConfigOptions {
  pathname: string;
  apiDocsUrl?: string | null;
  cloudBillingEnabled?: boolean;
  registryEligible?: boolean;
  permissions?: RolePermissionAttributes;
}

// Local Server only: every Cloud & Private Cloud capability in one place.
function getPremiumSection(pathname: string): NavigationSection {
  return {
    label: "PREMIUM",
    premium: true,
    items: [
      {
        kind: NAVIGATION_ITEM_KIND.LINK,
        href: "/issues",
        label: "Exploitability issues",
        icon: Crosshair,
        active: isRouteActive(pathname, "/issues"),
        premium: true,
      },
      {
        kind: NAVIGATION_ITEM_KIND.LINK,
        href: "/realtime",
        label: "Realtime",
        icon: Radar,
        active: isRouteActive(pathname, "/realtime"),
        premium: true,
      },
      {
        kind: NAVIGATION_ITEM_KIND.CLOUD_UPGRADE,
        label: "AI Security",
        icon: Bot,
        cloudUpgradeFeature: CLOUD_UPGRADE_FEATURE.AI_SECURITY,
      },
      {
        kind: NAVIGATION_ITEM_KIND.CLOUD_UPGRADE,
        label: "Registry",
        icon: Package,
        cloudUpgradeFeature: CLOUD_UPGRADE_FEATURE.REGISTRY,
      },
      {
        kind: NAVIGATION_ITEM_KIND.CLOUD_UPGRADE,
        label: "Import findings",
        icon: Upload,
        cloudUpgradeFeature: CLOUD_UPGRADE_FEATURE.CLI_IMPORT,
      },
      {
        kind: NAVIGATION_ITEM_KIND.CLOUD_UPGRADE,
        label: "Scan configurations",
        icon: SlidersHorizontal,
        cloudUpgradeFeature: CLOUD_UPGRADE_FEATURE.SCAN_CONFIGURATION,
      },
      {
        kind: NAVIGATION_ITEM_KIND.CLOUD_UPGRADE,
        label: "Cross-provider compliance",
        icon: Layers,
        cloudUpgradeFeature: CLOUD_UPGRADE_FEATURE.CROSS_PROVIDER_COMPLIANCE,
      },
    ],
  };
}

function isRouteActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function hasRequiredPermission(
  item: NavigationItem | NavigationChild,
  permissions?: RolePermissionAttributes,
) {
  return (
    item.requiredPermission === undefined ||
    permissions?.[item.requiredPermission] !== false
  );
}

export function filterNavigationByPermissions(
  sections: NavigationSection[],
  permissions?: RolePermissionAttributes,
) {
  return sections
    .map((section) => ({
      ...section,
      items: section.items
        .filter((item) => hasRequiredPermission(item, permissions))
        .map((item) =>
          item.kind === NAVIGATION_ITEM_KIND.COLLAPSIBLE
            ? {
                ...item,
                children: item.children.filter((child) =>
                  hasRequiredPermission(child, permissions),
                ),
              }
            : item,
        ),
    }))
    .filter((section) => section.items.length > 0);
}

export function getNavigationConfig({
  pathname,
  apiDocsUrl = null,
  cloudBillingEnabled = false,
  registryEligible = false,
  permissions,
}: NavigationConfigOptions): NavigationSection[] {
  const isCloudEnvironment = isCloud();
  const apiReferenceUrl = isCloudEnvironment
    ? "https://api.prowler.com/api/v1/docs"
    : apiDocsUrl;

  const sections: NavigationSection[] = [
    {
      items: [
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: "/",
          label: "Overview",
          icon: SquareChartGantt,
          active: pathname === "/",
        },
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: "/workloads",
          label: "Workloads",
          icon: Layers,
          active: isRouteActive(pathname, "/workloads"),
        },
        // Right below Overview: it is the overview of the AI estate.
        ...(isCloudEnvironment
          ? [
              {
                kind: NAVIGATION_ITEM_KIND.LINK,
                href: "/ai-security",
                label: "AI Security",
                icon: Bot,
                active: isRouteActive(pathname, "/ai-security"),
                highlight: true,
              } as const,
            ]
          : []),
        ...(!isCloudEnvironment
          ? [
              {
                kind: NAVIGATION_ITEM_KIND.LINK,
                href: LIGHTHOUSE_ROUTE.AGENTS,
                label: "Agents",
                icon: BotMessageSquare,
                active: isRouteActive(pathname, LIGHTHOUSE_ROUTE.AGENTS),
              } satisfies NavigationItem,
            ]
          : []),
      ],
    },
    {
      label: "SECURITY",
      items: [
        // First: the exploitable issues are what to fix before anything else.
        ...(isCloudEnvironment
          ? [
              {
                kind: NAVIGATION_ITEM_KIND.LINK,
                href: "/issues",
                label: "Exploitability issues",
                icon: Crosshair,
                active: isRouteActive(pathname, "/issues"),
                highlight: true,
              } as const,
            ]
          : []),
        ...(isCloudEnvironment
          ? [
              {
                kind: NAVIGATION_ITEM_KIND.LINK,
                href: "/realtime",
                label: "Realtime",
                icon: Radar,
                active: isRouteActive(pathname, "/realtime"),
                highlight: true,
              } as const,
            ]
          : []),
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: "/compliance",
          label: "Compliance",
          icon: ShieldCheck,
          active: isRouteActive(pathname, "/compliance"),
        },
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: "/findings?filter[muted]=false&filter[status__in]=FAIL",
          label: "Findings",
          icon: Tag,
          active: isRouteActive(pathname, "/findings"),
        },
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: "/data-discovery",
          label: "Data Discovery",
          icon: ScanSearch,
          active: isRouteActive(pathname, "/data-discovery"),
        },
        ...(!isCloudEnvironment
          ? [
              {
                kind: NAVIGATION_ITEM_KIND.LINK,
                href: "/alerts",
                label: "Alerts",
                icon: Bell,
                active: isRouteActive(pathname, "/alerts"),
              } as const,
            ]
          : []),
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: "/attack-paths",
          label: "Attack Paths",
          icon: GitBranch,
          active: isRouteActive(pathname, "/attack-paths"),
        },
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: "/scans",
          label: "Scans",
          icon: Timer,
          active:
            isRouteActive(pathname, "/scans") &&
            !isRouteActive(pathname, "/scans/config"),
        },
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: "/resources",
          label: "Resources",
          icon: Warehouse,
          active: isRouteActive(pathname, "/resources"),
        },
        ...(registryEligible
          ? [
              {
                kind: NAVIGATION_ITEM_KIND.LINK,
                href: "/registry",
                label: "Registry",
                icon: Package,
                active: isRouteActive(pathname, "/registry"),
                highlight: true,
              } as const,
            ]
          : []),
      ],
    },
    ...(!isCloudEnvironment ? [getPremiumSection(pathname)] : []),
    {
      label: "SETTINGS",
      items: [
        {
          kind: NAVIGATION_ITEM_KIND.COLLAPSIBLE,
          label: "Configuration",
          icon: Settings,
          defaultOpen: true,
          children: [
            {
              kind: NAVIGATION_ITEM_KIND.LINK,
              href: "/providers",
              label: "Providers",
              active: isRouteActive(pathname, "/providers"),
            },
            ...(isCloudEnvironment
              ? [
                  {
                    kind: NAVIGATION_ITEM_KIND.LINK,
                    href: "/alerts",
                    label: "Alerts",
                    active: isRouteActive(pathname, "/alerts"),
                  } as const,
                ]
              : []),
            {
              kind: NAVIGATION_ITEM_KIND.LINK,
              href: "/mutelist",
              label: "Mutelist",
              active: pathname === "/mutelist",
            },
            ...(isCloudEnvironment
              ? [
                  {
                    kind: NAVIGATION_ITEM_KIND.LINK,
                    href: "/scans/config",
                    label: "Scans",
                    active: isRouteActive(pathname, "/scans/config"),
                  } as const,
                ]
              : []),
            {
              kind: NAVIGATION_ITEM_KIND.LINK,
              href: "/integrations",
              label: "Integrations",
              requiredPermission: NAVIGATION_PERMISSION.MANAGE_INTEGRATIONS,
              active: isRouteActive(pathname, "/integrations"),
            },
            ...(isCloudEnvironment
              ? [
                  {
                    kind: NAVIGATION_ITEM_KIND.LINK,
                    href: LIGHTHOUSE_ROUTE.SETTINGS,
                    label: "Lighthouse AI",
                    active: isRouteActive(pathname, LIGHTHOUSE_ROUTE.SETTINGS),
                  } as const,
                ]
              : []),
          ],
        },
        {
          kind: NAVIGATION_ITEM_KIND.COLLAPSIBLE,
          label: "Organization",
          icon: Users,
          defaultOpen: false,
          children: [
            {
              kind: NAVIGATION_ITEM_KIND.LINK,
              href: "/users",
              label: "Users",
              active: isRouteActive(pathname, "/users"),
            },
            {
              kind: NAVIGATION_ITEM_KIND.LINK,
              href: "/invitations",
              label: "Invitations",
              active: isRouteActive(pathname, "/invitations"),
            },
            {
              kind: NAVIGATION_ITEM_KIND.LINK,
              href: "/roles",
              label: "Roles",
              active: isRouteActive(pathname, "/roles"),
            },
          ],
        },
        ...(isCloudEnvironment && cloudBillingEnabled
          ? [
              {
                kind: NAVIGATION_ITEM_KIND.LINK,
                href: "/billing",
                label: "Billing",
                icon: CreditCard,
                requiredPermission: NAVIGATION_PERMISSION.MANAGE_BILLING,
                active: isRouteActive(pathname, "/billing"),
              } as const,
            ]
          : []),
      ],
    },
    {
      label: "HELP",
      items: [
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: siteConfig.documentation,
          label: "Documentation",
          icon: FileText,
          target: "_blank",
        },
        ...(apiReferenceUrl
          ? [
              {
                kind: NAVIGATION_ITEM_KIND.LINK,
                href: apiReferenceUrl,
                label: "API Reference",
                icon: Code,
                target: "_blank",
              } as const,
            ]
          : []),
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: siteConfig.support,
          label: "Support",
          icon: MessageCircleQuestion,
          target: "_blank",
        },
        {
          kind: NAVIGATION_ITEM_KIND.LINK,
          href: "https://hub.prowler.com/",
          label: "Prowler Hub",
          icon: LayoutGrid,
          target: "_blank",
          tooltip: "Looking for all available checks? learn more.",
        },
      ],
    },
  ];

  return filterNavigationByPermissions(sections, permissions);
}
