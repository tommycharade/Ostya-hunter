import { UserCog } from "lucide-react";

import { OrganisationBoundary } from "@/app/(prowler)/agents/_components/organisation-boundary";
import { ContentLayout } from "@/components/shadcn/content-layout";

import { getAgentPolicy, updateAgentPolicy } from "./actions";
import { PolicyEditor } from "./policy-editor";

export default async function AgentAccess() {
  const policy = await getAgentPolicy();
  return (
    <ContentLayout title="Agent access" icon={<UserCog aria-hidden="true" />}>
      {policy ? (
        <OrganisationBoundary scope={policy.scope}>
          <PolicyEditor
            settings={policy.settings}
            save={updateAgentPolicy.bind(null, policy.scope)}
          />
        </OrganisationBoundary>
      ) : (
        <p role="alert">
          Agent settings are unavailable. Check your organisation permissions
          and try again.
        </p>
      )}
    </ContentLayout>
  );
}
