import { agentHandle } from "@jini-ai/core/agent-handles";

import { type PublishSectionId } from "@tovu/publish-content-ui";

import { usePublishSectionButton } from "./hooks/use-publish-section-button.hooks";

import { PublishSectionButton as JiniPublishSectionButton, type PublishSectionButtonProps as JiniPublishSectionButtonProps } from "@jini-ai/cms/react/publish-content/PublishSectionButton";

type PublishSectionButtonProps = Pick<JiniPublishSectionButtonProps<PublishSectionId>, "section"> & {
  className?: string;
  usePublishSectionButtonHook?: JiniPublishSectionButtonProps<PublishSectionId>["usePublishSectionButtonHook"];
};

export function PublishSectionButton({ section, className, usePublishSectionButtonHook = usePublishSectionButton }: PublishSectionButtonProps, _optional: Record<string, never> = {}) {
  return (
    <JiniPublishSectionButton
      section={section}
      className={className}
      usePublishSectionButtonHook={usePublishSectionButtonHook}
      agentHandle={agentHandle}
      agentLabel={`Publish ${section} to the live site`}
    />
  );
}
