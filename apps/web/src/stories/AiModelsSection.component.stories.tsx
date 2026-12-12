import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";
import { Link } from "@mui/material";

import { AiModelsSectionUI } from "../components/AiModelsSection.component";
import { AiProviderAccountsUI } from "../components/AiProviderAccounts.component";
import {
  ACCOUNT_OPTIONS,
  ACCOUNTS,
  DEFAULT_ROLES,
  ORG_ROLES,
  PAUSED_ROLES,
  REJECTED_ACCOUNTS,
  FALLBACK_ROLES,
  MIXED_ROLES,
  MULTI_PROVIDER_ROLES,
} from "./ai-models-fixtures";

const meta = {
  title: "Components/AiModelsSection",
  component: AiModelsSectionUI,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
  args: {
    roles: DEFAULT_ROLES,
    isSaving: false,
    saveError: null,
    upgradeAction: <Link href="#">Upgrade your plan</Link>,
    onSaveOpen: fn(),
    onSave: fn(() => Promise.resolve()),
  },
} satisfies Meta<typeof AiModelsSectionUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every role on its default. Change a picker to see Save and Discard. */
export const Default: Story = {};

/** Saved choices on two roles; one model retires soon. */
export const MixedSelections: Story = { args: { roles: MIXED_ROLES } };

/** One role per fallback reason, with the notice. */
export const Fallback: Story = { args: { roles: FALLBACK_ROLES } };

/** The agent can move to another provider: saving that shows the
 *  existing-sessions warning. */
export const MultipleProviders: Story = {
  args: { roles: MULTI_PROVIDER_ROLES },
};

/** A caller without permission to change models. */
export const ReadOnly: Story = {
  args: {
    roles: MIXED_ROLES,
    readOnlyReason:
      "You can see these settings. Changing them needs permission to change the organization's AI models.",
  },
};

/** The save is in flight (open a change and Save to see the dialog). */
export const Saving: Story = { args: { isSaving: true } };

/** A save the server refused (shown in the confirmation). */
export const SaveError: Story = {
  args: {
    saveError: {
      message: "Your plan doesn't include Claude Opus 4.8 for Portal agent.",
      code: "AI_MODEL_NOT_IN_PLAN",
    },
    onSave: fn(() => Promise.reject(new Error("refused"))),
  },
};

export const Loading: Story = { args: { roles: undefined, loading: true } };

export const LoadError: Story = {
  args: {
    roles: undefined,
    loadError: "Couldn't load the AI model settings. Try again in a moment.",
  },
};

/** With the Provider accounts part, for a caller who can manage keys. */
export const WithProviderAccounts: Story = {
  args: {
    providerAccounts: (
      <AiProviderAccountsUI
        accounts={ACCOUNTS}
        entitled
        onAdd={fn()}
        onReplace={fn()}
        onRemove={fn()}
      />
    ),
  },
};

/** #1181: the agent runs on the org's Anthropic account; each role's
 *  account selector offers the accounts with a model for it. */
export const OnOrgAccount: Story = {
  args: { roles: ORG_ROLES, accounts: ACCOUNT_OPTIONS },
};

/** #1181: the agent's account was rejected, so AI is paused for it. */
export const Paused: Story = {
  args: {
    roles: PAUSED_ROLES,
    accounts: ACCOUNT_OPTIONS,
    providerAccounts: (
      <AiProviderAccountsUI
        accounts={REJECTED_ACCOUNTS}
        entitled
        onAdd={fn()}
        onReplace={fn()}
        onRemove={fn()}
      />
    ),
  },
};

/** #1181: a caller who can change models but not manage provider accounts:
 *  the role on the org's account is read-only for them. */
export const OrgAccountLocked: Story = {
  args: { roles: ORG_ROLES, canUseOrgAccounts: false },
};
