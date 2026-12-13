import type { TierPolicy } from "@portalai/core/models";
import {
  isBuiltinToolpackSlug,
  type AiModelRole,
} from "@portalai/core/registries";

import { DbService } from "./db.service.js";
import { TierService } from "./tier.service.js";
import { createLogger } from "../utils/logger.util.js";
import {
  tierEntriesForRole,
  type AiCatalogEntry,
} from "../config/ai-catalog.config.js";

const logger = createLogger({ module: "entitlement-service" });

export interface BuiltinPackSplit {
  /** Configured ∩ entitled — the packs whose tools actually exist. */
  effective: string[];
  /** Configured \ entitled — configured, stripped, and nameable to the user. */
  unentitled: string[];
  /** The tier slug that resolved, for logs and denial messages. */
  tier: string;
}

/** One org-registered (webhook) toolpack, as an inventory entry (#306). */
export interface CustomPackSummary {
  /** The pack's registered slug-shaped name, e.g. `smoke`. */
  name: string;
  description: string | null;
  /** The tool names the pack provides, in registration order. */
  toolNames: string[];
}

/**
 * What a station is set up with, without its usable custom packs' details
 * (description, tools): enough to say which packs it has and which the plan
 * includes or excludes. `platform_help` reads this; a caller that lists the
 * custom packs' tools reads {@link StationPacks}.
 */
export interface StationPackSplit extends BuiltinPackSplit {
  /**
   * #848: built-in packs the org's plan includes that this station is not
   * configured with, in the plan's order. The system prompt names them so the
   * agent can say which pack a request needs and point at a station that has
   * it, instead of calling the request impossible.
   */
  otherPlanPacks: string[];
  /**
   * #848: how many custom packs are attached to the station, whether or not
   * the plan includes custom packs. A station carrying only these still has
   * packs; whether they build any tools is `customPacksEntitled`.
   */
  configuredCustomPackCount: number;
  /** Whether the plan includes custom packs (#214). When it doesn't, the
   *  attached ones build no tools. */
  customPacksEntitled: boolean;
  /**
   * #1045: the names of the custom packs attached to this station that the
   * plan excludes, sorted by name. Empty when the plan includes custom
   * packs. They build no tools and are not in `customPacks`; they are named
   * so the assistant can say the plan is why their tools are gone.
   */
  excludedCustomPacks: string[];
}

/** A station's packs: the built-in split plus its custom packs (#306). */
export interface StationPacks extends StationPackSplit {
  /**
   * Registered custom packs attached to this station. Empty when the org's
   * tier does not include custom toolpacks (#214) — their tools are not
   * constructed in that case, so naming them would describe nothing.
   */
  customPacks: CustomPackSummary[];
}

/**
 * The single definition of "which built-in packs does this org actually
 * have" (#284).
 *
 * #214 shipped the entitlement *mechanism* — `TierPolicy.entitlements
 * .builtinToolpacks` — and one reader, inside `ToolService
 * .buildAnalyticsTools`. Three more consumers arrived with #284 (the station
 * write guard, `buildStationContext`, and the `station_context` tool), and
 * "configured ∩ entitled" computed four different ways is exactly how the
 * surfaces drift apart. It lives here once.
 *
 * Fail-closed by shape: an unresolvable tier policy throws rather than
 * returning a permissive default. A DB outage already fails whatever it was
 * serving, and a guard that failed open would reintroduce the silent state
 * this ticket removes. The *client* fails open (a stale side query must not
 * forbid legitimate work); the server does not.
 */
export class EntitlementService {
  /**
   * Split an org's configured built-in slugs by what its tier includes.
   * Input order is preserved in both lists.
   *
   * An empty `configuredSlugs` short-circuits: no org read, no tier resolve.
   * That keeps a rename-only station PATCH free of entitlement queries.
   */
  static async splitBuiltinPacks(
    organizationId: string,
    configuredSlugs: readonly string[]
  ): Promise<BuiltinPackSplit> {
    if (configuredSlugs.length === 0) {
      return { effective: [], unentitled: [], tier: "" };
    }

    const policy = await EntitlementService.resolvePolicy(organizationId);
    return EntitlementService.splitByPolicy(policy, configuredSlugs);
  }

  /** The split itself, against a policy the caller already resolved. */
  private static splitByPolicy(
    policy: TierPolicy,
    configuredSlugs: readonly string[]
  ): BuiltinPackSplit {
    const entitled = new Set(policy.entitlements.builtinToolpacks);

    // A tier row may carry slugs for packs that ship in a later deploy.
    // They entitle nothing, but support needs to see them.
    const unknown = policy.entitlements.builtinToolpacks.filter(
      (s) => !isBuiltinToolpackSlug(s)
    );
    if (unknown.length > 0) {
      logger.warn(
        { slugs: unknown, tier: policy.tier },
        "Tier allowlist carries slugs unknown to the toolpack registry; ignoring them"
      );
    }

    const effective: string[] = [];
    const unentitled: string[] = [];
    for (const slug of configuredSlugs) {
      (entitled.has(slug) ? effective : unentitled).push(slug);
    }

    return { effective, unentitled, tier: policy.tier };
  }

  /**
   * The single derivation of what packs a station actually has — built-in
   * **and** custom (#306).
   *
   * Before this, three paths answered the question from `builtinSlug` alone
   * while `ToolService.buildAnalyticsTools` correctly read both columns. So a
   * registered custom pack was attached and callable but absent from every
   * inventory the agent reads, and the agent denied tools it held. Worse,
   * `splitBuiltinPacks` classifies any non-builtin ref as *unentitled*, so a
   * custom pack that did reach it would be reported to the user as a plan
   * limit — which is where the spurious "check Subscription & Billing"
   * guidance came from.
   *
   * Custom packs are left out of `customPacks` when the tier's
   * `customToolpacks` entitlement is false, matching #214: registrations
   * survive a downgrade and their tools stop being offered, so the list of
   * callable packs must not carry them. Their names are reported apart, in
   * `excludedCustomPacks`, so the plan can be given as the reason (#1045).
   */
  static async resolveStationPacks(
    stationId: string,
    organizationId: string
  ): Promise<StationPacks> {
    const { split, customPackIds } = await EntitlementService.readStationPacks(
      stationId,
      organizationId
    );

    // Gate before the lookup: an unentitled org shouldn't pay for the
    // decrypting read (its excluded packs' names are already on the split).
    if (customPackIds.length === 0 || !split.customPacksEntitled) {
      return { ...split, customPacks: [] };
    }

    const packs =
      await DbService.repository.organizationToolpacks.findManyByIds(
        customPackIds,
        { organizationId }
      );

    return {
      ...split,
      // Sorted, like the excluded names: this read has no defined order, and
      // the prompt lists these every turn.
      customPacks: packs
        .map((p) => ({
          name: p.name,
          description: p.description,
          toolNames: p.tools.map((t) => t.name),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /**
   * The same derivation without the custom packs' full rows, for a caller
   * that needs to know what the station has but not list its custom packs'
   * tools (`platform_help`). That read decrypts stored pack credentials, and
   * this result has no `customPacks` to mistake for "none attached". It does
   * carry the names of custom packs the plan excludes.
   */
  static async resolveStationPackSplit(
    stationId: string,
    organizationId: string
  ): Promise<StationPackSplit> {
    const { split } = await EntitlementService.readStationPacks(
      stationId,
      organizationId
    );
    return split;
  }

  private static async readStationPacks(
    stationId: string,
    organizationId: string
  ): Promise<{ split: StationPackSplit; customPackIds: string[] }> {
    const rows =
      await DbService.repository.stationToolpacks.findByStationId(stationId);

    const builtinSlugs = rows
      .map((r) => r.builtinSlug)
      .filter((s): s is string => s !== null);
    const customPackIds = rows
      .map((r) => r.organizationToolpackId)
      .filter((id): id is string => id !== null);

    // One org read and one tier resolve serve the split, the plan's other
    // packs (#848) and the custom-pack entitlement: this runs on every turn.
    const policy = await EntitlementService.resolvePolicy(organizationId);
    const { effective, unentitled, tier } = EntitlementService.splitByPolicy(
      policy,
      builtinSlugs
    );

    const configured = new Set(builtinSlugs);
    const otherPlanPacks = policy.entitlements.builtinToolpacks.filter(
      (slug) => isBuiltinToolpackSlug(slug) && !configured.has(slug)
    );

    // #1045: names only, and only when there is something to name. An org
    // in this state pays one small extra query per derivation. Not the
    // decrypting read: nothing here uses a pack's credentials.
    const customPacksEntitled = policy.entitlements.customToolpacks;
    let excludedCustomPacks: string[] = [];
    if (customPackIds.length > 0 && !customPacksEntitled) {
      const named =
        await DbService.repository.organizationToolpacks.findNamesByIds(
          customPackIds,
          { organizationId }
        );
      excludedCustomPacks = named.map((p) => p.name).sort();
    }

    return {
      split: {
        effective,
        unentitled,
        otherPlanPacks,
        configuredCustomPackCount: customPackIds.length,
        customPacksEntitled,
        excludedCustomPacks,
        tier,
      },
      customPackIds,
    };
  }

  /** Whether the org's tier includes custom RBAC authoring (#622). */
  static async customRbacEntitled(organizationId: string): Promise<boolean> {
    const policy = await EntitlementService.resolvePolicy(organizationId);
    return policy.entitlements.customRbac;
  }

  /**
   * Whether the org's tier includes custom (organization) tool packs (#214),
   * with the tier slug for the refusal's log line. The station write guard
   * holds a newly added custom pack to it (#1063), as it holds a built-in to
   * `splitBuiltinPacks`. Fail-closed the same way: an unresolvable policy
   * throws.
   */
  static async customPacksEntitlement(
    organizationId: string
  ): Promise<{ entitled: boolean; tier: string }> {
    const policy = await EntitlementService.resolvePolicy(organizationId);
    return {
      entitled: policy.entitlements.customToolpacks,
      tier: policy.tier,
    };
  }

  /**
   * Whether the org's tier lets it run AI features on its own provider
   * accounts (#1181). Fail-closed: an unresolvable policy throws, and the
   * org account is refused rather than assumed.
   */
  static async byoModelCredentialsEntitled(
    organizationId: string
  ): Promise<boolean> {
    const policy = await EntitlementService.resolvePolicy(organizationId);
    return policy.entitlements.byoModelCredentials;
  }

  /** Whether the org's tier includes advanced (SQL) view filters (#644). */
  static async advancedViewFiltersEntitled(
    organizationId: string
  ): Promise<boolean> {
    const policy = await EntitlementService.resolvePolicy(organizationId);
    return policy.entitlements.advancedViewFilters;
  }

  /**
   * The models the org's tier lets `role` use on the platform's account
   * (#1177): the role's default first, then those the tier lists that this
   * install's catalog offers. Fail-closed like the pack checks: an
   * unresolvable policy throws.
   */
  static async modelChoices(
    organizationId: string,
    role: AiModelRole
  ): Promise<AiCatalogEntry[]> {
    const policy = await EntitlementService.resolvePolicy(organizationId);
    return tierEntriesForRole(role, policy.entitlements.allowedModels);
  }

  /** Whether the org's tier lets `role` use `modelId` on the platform's
   *  account (#1177). #1179's save route refuses a selection on false. */
  static async modelEntitled(
    organizationId: string,
    role: AiModelRole,
    modelId: string
  ): Promise<boolean> {
    const choices = await EntitlementService.modelChoices(organizationId, role);
    return choices.some((e) => e.id === modelId);
  }

  /**
   * Resolve the org's tier policy. A missing org row resolves the default
   * tier (`resolveTier` handles the empty slug), which keeps the behavior
   * identical to the pre-#284 reader in `tools.service.ts`.
   */
  private static async resolvePolicy(organizationId: string) {
    const org =
      await DbService.repository.organizations.findById(organizationId);
    return TierService.resolveTier(org ?? { tier: "" });
  }
}
