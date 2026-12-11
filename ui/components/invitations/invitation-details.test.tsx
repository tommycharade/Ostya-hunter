import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { InvitationDetails } from "./invitation-details";

describe("InvitationDetails", () => {
  it("renders the share link using the configured application origin", () => {
    vi.stubEnv("AUTH_URL", "https://ostya.example.test");

    const markup = renderToString(
      <InvitationDetails
        attributes={{
          email: "fixture@example.invalid",
          state: "pending",
          token: "invite-token",
          expires_at: "2026-12-18T13:00:00Z",
          inserted_at: "2026-12-11T13:00:00Z",
          updated_at: "2026-12-11T13:00:00Z",
        }}
        selfLink="/api/v1/tenants/invitations/fixture"
      />,
    );

    expect(markup).toContain(
      "https://ostya.example.test/invitation/accept?invitation_token=invite-token",
    );
  });
});
