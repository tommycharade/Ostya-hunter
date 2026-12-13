import { NextRequest, NextResponse } from "next/server";
import type { NextAuthRequest } from "next-auth";

import { auth } from "@/auth.config";
import { getCspHeader } from "@/lib/csp";
import {
  GATED_INTEGRATIONS,
  isGatedIntegrationEnabled,
  readGatedEnv,
} from "@/lib/integrations";
import {
  SLACK_CALLBACK_PATH,
  SLACK_EXPIRED_CALLBACK_URL,
} from "@/lib/integrations/slack-connect-status";
import { REGISTRY_ACCESS } from "@/lib/registry/access";
import { evaluateRegistryAccess } from "@/lib/registry/access.server";
import { readRegistryPresentation } from "@/lib/registry/presentation";
import { readEnv } from "@/lib/runtime-env";
import { isCloud } from "@/lib/shared/env";
import { copyAttributionParams } from "@/lib/utm";

const publicRoutes = [
  "/sign-in",
  "/sign-up",
  "/invitation/accept",
  // In Cloud uncomment the following lines:
  // "/reset-password",
  // "/email-verification",
  // "/set-password",
];

const isPublicRoute = (pathname: string): boolean => {
  return publicRoutes.some((route) => pathname.startsWith(route));
};

const withSecurityHeaders = (response: NextResponse): NextResponse => {
  response.headers.set(
    "Content-Security-Policy",
    getCspHeader({
      cloudEnabled: isCloud(),
      registryImageOrigins: readRegistryPresentation().imageOrigins,
      posthogEnabled: isGatedIntegrationEnabled(GATED_INTEGRATIONS.posthog),
      posthogKey: readGatedEnv(
        "UI_POSTHOG_ENABLED",
        "UI_POSTHOG_KEY",
        "POSTHOG_KEY",
      ),
      posthogIngestionHost: readGatedEnv(
        "UI_POSTHOG_ENABLED",
        "UI_POSTHOG_HOST",
        "POSTHOG_HOST",
      ),
      posthogUiHost: readGatedEnv("UI_POSTHOG_ENABLED", "UI_POSTHOG_UI_HOST"),
      posthogToolbarEnabled: process.env.NODE_ENV === "development",
    }),
  );
  return response;
};

const redirect = (url: URL): NextResponse =>
  withSecurityHeaders(NextResponse.redirect(url));

// NextAuth's auth() wrapper - renamed from middleware to proxy
const authorize = auth(async (req: NextAuthRequest) => {
  const { pathname } = req.nextUrl;

  const user = req.auth?.user;
  const sessionError = req.auth?.error;
  const cloudBillingEnabled =
    (readEnv("CLOUD_BILLING_ENABLED") ?? "false") !== "false";

  // If there's a session error (e.g., RefreshAccessTokenError), redirect to login with error info
  if (sessionError && !isPublicRoute(pathname)) {
    const signInUrl = new URL("/sign-in", req.url);
    signInUrl.searchParams.set("error", sessionError);
    signInUrl.searchParams.set(
      "callbackUrl",
      pathname === SLACK_CALLBACK_PATH
        ? SLACK_EXPIRED_CALLBACK_URL
        : pathname + req.nextUrl.search,
    );
    if (pathname !== SLACK_CALLBACK_PATH) {
      copyAttributionParams(req.nextUrl.searchParams, signInUrl.searchParams);
    }
    return redirect(signInUrl);
  }

  if (!user && !isPublicRoute(pathname)) {
    const signInUrl = new URL("/sign-in", req.url);
    signInUrl.searchParams.set(
      "callbackUrl",
      pathname === SLACK_CALLBACK_PATH
        ? SLACK_EXPIRED_CALLBACK_URL
        : pathname + req.nextUrl.search,
    );
    if (pathname !== SLACK_CALLBACK_PATH) {
      copyAttributionParams(req.nextUrl.searchParams, signInUrl.searchParams);
    }
    return redirect(signInUrl);
  }

  if (
    pathname.startsWith("/billing") &&
    (!isCloud() ||
      !cloudBillingEnabled ||
      user?.permissions?.manage_billing !== true)
  ) {
    return redirect(new URL("/profile", req.url));
  }

  if (
    (pathname === "/registry" || pathname.startsWith("/registry/")) &&
    (await evaluateRegistryAccess(req.auth?.accessToken)).status !==
      REGISTRY_ACCESS.ELIGIBLE
  ) {
    return redirect(new URL("/profile", req.url));
  }

  if (user?.permissions) {
    const permissions = user.permissions;

    if (
      pathname.startsWith("/integrations") &&
      !permissions.manage_integrations
    ) {
      return redirect(new URL("/profile", req.url));
    }
  }

  if (pathname === "/architect-canvas/index.html") {
    // Only an authenticated Hunter architecture page can embed the bundled canvas.
    const response = NextResponse.next();
    response.headers.set(
      "Content-Security-Policy",
      [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "worker-src 'self' blob:",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'",
        "sandbox allow-scripts allow-same-origin allow-downloads",
      ].join("; "),
    );
    return response;
  }

  return withSecurityHeaders(NextResponse.next());
});

// Auth.js rotates the session on the outgoing response. Server components and
// actions in this very request must not redeem the same refresh token again.
export default async function proxy(...args: Parameters<typeof authorize>) {
  const response = await authorize(...args);
  if (
    !response?.headers.has("x-middleware-next") ||
    !response.headers.has("set-cookie")
  ) {
    return response;
  }
  const cookies = new NextResponse(null, { headers: response.headers }).cookies
    .getAll()
    .filter(({ name }) =>
      /^(?:__Secure-)?authjs\.session-token(?:\.\d+)?$/.test(name),
    );
  if (!cookies.length) return response;

  const request = new NextRequest(args[0].url, { headers: args[0].headers });
  for (const { name, value, maxAge } of cookies) {
    if (!value || maxAge === 0) request.cookies.delete(name);
    else request.cookies.set(name, value);
  }
  const upstream = NextResponse.next({ request: { headers: request.headers } });
  upstream.headers.forEach((value, key) => response.headers.set(key, value));
  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - api (API routes)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - *.png, *.jpg, *.jpeg, *.svg, *.ico (image files)
     */
    "/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|ico|css|js)$).*)",
  ],
};
