import type { AuthenticationProviderSchema } from "@jini-ai/admin/screens/authentication/model/provider-schemas";
import {
  FACEBOOK_VISITOR_AUTH_PROVIDER,
  GOOGLE_VISITOR_AUTH_PROVIDER,
  LINKEDIN_VISITOR_AUTH_PROVIDER,
  type VisitorAuthProviderDefinition,
} from "@jini-ai/capability-providers/visitor-auth";

type PreviewCopy = {
  subtitle: string;
  fields: Readonly<Record<string, { placeholder: string; hint: string }>>;
};

/** Project shared provider metadata into the disabled credential preview. */
function providerPreview(
  required: { id: AuthenticationProviderSchema["id"]; provider: VisitorAuthProviderDefinition; copy: PreviewCopy },
  _optional = {},
): AuthenticationProviderSchema {
  const { id, provider, copy } = required;
  return {
    id,
    label: provider.label,
    subtitle: copy.subtitle,
    fields: provider.credentialSchema.filter((field) => field.required).map((field) => ({
      key: field.key,
      label: field.label,
      kind: field.kind === "secret" ? "password" : "text",
      required: true,
      placeholder: copy.fields[field.key]?.placeholder ?? "",
      hint: copy.fields[field.key]?.hint ?? "",
    })),
  };
}

export const AUTHENTICATION_PROVIDER_SCHEMAS: readonly AuthenticationProviderSchema[] = [
  providerPreview({
    id: "google",
    provider: GOOGLE_VISITOR_AUTH_PROVIDER,
    copy: {
      subtitle: "OAuth client credentials for Google sign-in.",
      fields: {
        clientId: { placeholder: "1234567890-example.apps.googleusercontent.com", hint: "OAuth 2.0 Web application client ID from Google Cloud Console." },
        clientSecret: { placeholder: "Enter Google client secret", hint: "OAuth 2.0 client secret paired with the client ID." },
      },
    },
  }),
  providerPreview({
    id: "facebook",
    provider: FACEBOOK_VISITOR_AUTH_PROVIDER,
    copy: {
      subtitle: "OAuth app credentials for Facebook sign-in.",
      fields: {
        appId: { placeholder: "Enter Meta app ID", hint: "Application ID from Meta for Developers." },
        appSecret: { placeholder: "Enter Meta app secret", hint: "Application secret paired with the app ID." },
      },
    },
  }),
  providerPreview({
    id: "linkedin",
    provider: LINKEDIN_VISITOR_AUTH_PROVIDER,
    copy: {
      subtitle: "OAuth client credentials for LinkedIn sign-in.",
      fields: {
        clientId: { placeholder: "Enter LinkedIn client ID", hint: "OAuth 2.0 client ID from the LinkedIn developer application." },
        clientSecret: { placeholder: "Enter LinkedIn client secret", hint: "OAuth 2.0 client secret paired with the client ID." },
      },
    },
  }),
];
