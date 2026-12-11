import { Settings2 } from "lucide-react";

import { listArchitectureProfiles } from "@/actions/architecture/profiles";
import { EditProfile } from "@/components/architecture/edit-profile";
import { Card, CardContent, CardHeader } from "@/components/shadcn";
import { ContentLayout } from "@/components/shadcn/content-layout";

export default async function ArchitectureProfilesPage() {
  const profiles = await listArchitectureProfiles();
  return (
    <ContentLayout title="Architectural profiles" icon={<Settings2 />}>
      <div className="flex min-w-0 flex-col gap-4">
        <Card variant="base" padding="lg">
          <CardHeader>
            <h2>Saved profiles</h2>
          </CardHeader>
          <CardContent className="space-y-2">
            {profiles.length === 0 && (
              <p className="text-text-neutral-secondary">
                Create a profile to apply regional, compute and principle
                settings to future revisions.
              </p>
            )}
            {profiles.map((profile) => (
              <details
                key={`${profile.id}/${profile.attributes.version}`}
                className="border-border-neutral-secondary rounded-md border px-3 py-2"
              >
                <summary className="cursor-pointer text-sm font-medium break-words">
                  {profile.attributes.name} ·{" "}
                  {profile.attributes.cloud.toUpperCase()}
                  {profile.attributes.is_default && " · Default"}
                </summary>
                <div className="mt-3">
                  <EditProfile profile={profile} />
                </div>
              </details>
            ))}
          </CardContent>
        </Card>
        <Card variant="base" padding="lg">
          <CardHeader>
            <h2>Create profile</h2>
          </CardHeader>
          <CardContent>
            <EditProfile />
          </CardContent>
        </Card>
      </div>
    </ContentLayout>
  );
}
