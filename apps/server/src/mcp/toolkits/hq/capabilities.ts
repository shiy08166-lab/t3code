import {
  ProviderDriverKind,
  ProviderInstanceId,
  type HqAgentSetting,
  type HqMessageSetting,
} from "@t3tools/contracts";

/**
 * HQ dispatch resolution (t18 Step 7, KD5): pick instance+model by transport, capability
 * tags and model, filtered by project enablement. Mirrors resolveTarget/resolveTargetRechecking
 * semantics; pure — dispatch.ts (Step 8) owns persistence. MVP: provider-instance-backed
 * drivers only; acp/cli-bridge/http refuse with unsupported_transport (phase 2, AC-10/12).
 */

/**
 * The slice of a provider instance resolution needs. ServerProvider
 * (packages/contracts/src/server.ts:230) is structurally assignable, so the
 * caller can pass the live provider list without adaptation.
 */
export interface HqDispatchInstance {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  /** Instance-level health, mirroring resolveTarget's providerConstraints. */
  readonly enabled: boolean;
  readonly models: ReadonlyArray<{ readonly slug: string }>;
}

export interface HqDispatchModelSelection {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
}

/** The fallback rung that produced a selection; absent means the preferred model hit. */
export type HqDispatchFallbackRung = "same-driver-default" | "other-driver";

export interface HqDispatchFallback {
  readonly rung: HqDispatchFallbackRung;
  /** The preferred model that could not be served; absent when the contact named none. */
  readonly from?: string;
  readonly to: HqDispatchModelSelection;
}

/**
 * Visible fallback audit row (never silent): kind "system", action "fallback", attention
 * false. Deterministic id per contact+rung so a retry never shows twice. roomId defaults
 * to "" and createdAt to 0; the caller stamps both before persisting.
 */
export type HqDispatchAuditRow = HqMessageSetting;

export interface HqDispatchSuccess {
  readonly ok: true;
  readonly agentKey: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly modelSelection: HqDispatchModelSelection;
  /** Capability reason for the dispatch card (AC-02): tags plus how the model matched. */
  readonly reason: string;
  /** Present only when a fallback rung was used; the audit row is then always present too. */
  readonly fallback?: HqDispatchFallback;
  readonly audit?: HqDispatchAuditRow;
}

export type HqDispatchErrorCode =
  | "unsupported_transport"
  | "no_capable_provider"
  | "provider_disabled";

export interface HqDispatchFailure {
  readonly ok: false;
  readonly agentKey: string;
  readonly code: HqDispatchErrorCode;
  /** Visible hint for the room log; a refusal is never silent. */
  readonly message: string;
}

export type HqDispatchResolution = HqDispatchSuccess | HqDispatchFailure;

export interface HqDispatchOptions {
  /** Capability the dispatch needs; recorded in the reason when the contact carries it. */
  readonly capability?: string;
  /** Room the audit row belongs to; defaults to "" for the caller to stamp. */
  readonly roomId?: string;
  /**
   * Instances with an orchestration adapter, from providerAdapters.list().
   * Omitted means every instance is capable (the caller already filtered).
   */
  readonly orchestrationCapableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  /**
   * Project enablement, mirroring isProviderInstanceEnabledForProject. Omitted
   * means every instance is enabled for the project.
   */
  readonly isInstanceEnabledForProject?: (instanceId: ProviderInstanceId) => boolean;
  /**
   * Re-probe hook mirroring resolveTargetRechecking: on a no_capable_provider
   * refusal the resolver refreshes the preferred instance once and retries with
   * the returned list. Omitted means no recheck.
   */
  readonly refreshInstances?: (instanceId: ProviderInstanceId) => ReadonlyArray<HqDispatchInstance>;
}

export interface HqCapabilityDispatchOptions extends HqDispatchOptions {
  /** The capability the subtask needs, e.g. "code" or "reasoning" (AC-02). */
  readonly capability: string;
}

export interface HqCapabilityDispatchSuccess extends HqDispatchSuccess {
  /** The contact picked for the capability, in registry order. */
  readonly agentKey: string;
}

export type HqCapabilityDispatchResult = HqCapabilityDispatchSuccess | HqDispatchFailure;

/**
 * Built-in contact key → driver affinity, mirroring the built-in contacts in
 * apps/web/src/hq/registry.ts. Bring-your-own contacts have no affinity: they
 * match by advertised model, then by any capable driver.
 */
export const HQ_BUILT_IN_DRIVER_AFFINITY: Readonly<Record<string, ProviderDriverKind>> = {
  dsh: ProviderDriverKind.make("dsh"),
  claude: ProviderDriverKind.make("claudeAgent"),
  opencode: ProviderDriverKind.make("opencode"),
  codex: ProviderDriverKind.make("codex"),
};

const advertises = (instance: HqDispatchInstance, model: string): boolean =>
  instance.models.some((entry) => entry.slug === model);

const defaultModel = (instance: HqDispatchInstance): string | undefined => instance.models[0]?.slug;

/** The driver a contact prefers: its built-in affinity, else the driver advertising its model. */
const preferredDriver = (
  agent: HqAgentSetting,
  capablePool: ReadonlyArray<HqDispatchInstance>,
  preferredModel: string | undefined,
): ProviderDriverKind | undefined => {
  const affinity = HQ_BUILT_IN_DRIVER_AFFINITY[agent.key];
  if (affinity !== undefined) return affinity;
  if (preferredModel === undefined) return undefined;
  return capablePool.find((instance) => advertises(instance, preferredModel))?.driver;
};

const failure = (
  agent: HqAgentSetting,
  code: HqDispatchErrorCode,
  message: string,
): HqDispatchFailure => ({ ok: false, agentKey: agent.key, code, message });

const unsupportedTransportFailure = (agent: HqAgentSetting): HqDispatchFailure =>
  failure(
    agent,
    "unsupported_transport",
    `Contact ${agent.key} uses the ${agent.transport ?? "unknown"} transport, which cannot dispatch ` +
      `headlessly in the MVP. Only provider-instance-backed seats (mcp-seat) dispatch today; ` +
      `custom-ACP headless dispatch is phase 2. Keep the contact on mcp-seat or dispatch it manually.`,
  );

const capabilityReason = (
  agent: HqAgentSetting,
  capability: string | undefined,
  match: string,
): string => {
  const tags = agent.capabilityTags ?? [];
  const tagPart =
    tags.length > 0 ? `capability tags [${tags.join(", ")}]` : "no capability tags (user-edited)";
  const requested =
    capability !== undefined && tags.includes(capability)
      ? `matches requested capability "${capability}"; `
      : "";
  return `Dispatch to ${agent.key}: ${requested}${tagPart}; ${match}.`;
};

const fallbackAuditRow = (
  agent: HqAgentSetting,
  fallback: HqDispatchFallback,
  roomId: string,
): HqDispatchAuditRow => ({
  id: `dispatch-fallback-${agent.key}-${fallback.rung}`,
  roomId,
  authorKey: "system",
  kind: "system",
  body:
    `Dispatch fallback for ${agent.name}: preferred model ${fallback.from ?? "(none)"} was unavailable; ` +
    `using ${fallback.to.model} on instance ${fallback.to.instanceId} (${fallback.rung}).`,
  mentions: [],
  createdAt: 0,
  delivery: "sent",
  attention: false,
  action: "fallback",
  targetKey: agent.key,
});

const success = (
  agent: HqAgentSetting,
  instance: HqDispatchInstance,
  model: string,
  match: string,
  options: HqDispatchOptions,
  fallback?: HqDispatchFallback,
): HqDispatchSuccess => {
  const modelSelection: HqDispatchModelSelection = { instanceId: instance.instanceId, model };
  const base: HqDispatchSuccess = {
    ok: true,
    agentKey: agent.key,
    providerInstanceId: instance.instanceId,
    modelSelection,
    reason: capabilityReason(agent, options.capability, match),
  };
  if (fallback === undefined) return base;
  return {
    ...base,
    fallback,
    audit: fallbackAuditRow(agent, fallback, options.roomId ?? ""),
  };
};

/**
 * One resolution pass over a fixed instance list: transport gate, capability and
 * health pools, then the fallback chain preferred model → same-driver default →
 * another capable driver. Every refusal carries a visible hint.
 */
const resolveOnce = (
  agent: HqAgentSetting,
  instances: ReadonlyArray<HqDispatchInstance>,
  options: HqDispatchOptions,
): HqDispatchResolution => {
  const transport = agent.transport;
  if (transport !== undefined && transport !== "mcp-seat") {
    return unsupportedTransportFailure(agent);
  }

  const capablePool = instances.filter(
    (instance) =>
      instance.enabled &&
      (options.orchestrationCapableInstanceIds === undefined ||
        options.orchestrationCapableInstanceIds.has(instance.instanceId)),
  );
  const enabledPool = capablePool.filter(
    (instance) => options.isInstanceEnabledForProject?.(instance.instanceId) !== false,
  );
  const preferredModel = agent.model.trim() === "" ? undefined : agent.model.trim();
  const driver = preferredDriver(agent, capablePool, preferredModel);

  // Rung 0: the preferred model, affinity driver first, then registry order.
  if (preferredModel !== undefined) {
    const candidates = enabledPool.filter((instance) => advertises(instance, preferredModel));
    const picked = candidates.find((instance) => instance.driver === driver) ?? candidates[0];
    if (picked !== undefined) {
      return success(
        agent,
        picked,
        preferredModel,
        `preferred model ${preferredModel} matched on driver ${picked.driver}`,
        options,
      );
    }
  }

  // Rung 1: the same driver's default model (models[0], resolveTarget semantics).
  if (driver !== undefined) {
    const picked = enabledPool.find(
      (instance) => instance.driver === driver && defaultModel(instance) !== undefined,
    );
    const model = picked === undefined ? undefined : defaultModel(picked);
    if (picked !== undefined && model !== undefined) {
      const fallback: HqDispatchFallback = {
        rung: "same-driver-default",
        ...(preferredModel !== undefined ? { from: preferredModel } : {}),
        to: { instanceId: picked.instanceId, model },
      };
      return success(
        agent,
        picked,
        model,
        `preferred model unavailable; same-driver default ${model} on driver ${driver}`,
        options,
        fallback,
      );
    }
  }

  // Rung 2: another capable driver's default model. The preferred model cannot
  // be served here: any enabled instance advertising it already hit rung 0.
  const other = enabledPool.find(
    (instance) => instance.driver !== driver && defaultModel(instance) !== undefined,
  );
  if (other !== undefined) {
    const model = defaultModel(other);
    if (model !== undefined) {
      const fallback: HqDispatchFallback = {
        rung: "other-driver",
        ...(preferredModel !== undefined ? { from: preferredModel } : {}),
        to: { instanceId: other.instanceId, model },
      };
      return success(
        agent,
        other,
        model,
        `preferred model and same-driver default unavailable; another capable driver ${other.driver} serves ${model}`,
        options,
        fallback,
      );
    }
  }

  // Exhausted: classify the refusal so the hint names the real blocker.
  const matches = (instance: HqDispatchInstance): boolean =>
    (driver !== undefined && instance.driver === driver) ||
    (preferredModel !== undefined && advertises(instance, preferredModel));
  const disabledMatches = capablePool.filter(
    (instance) =>
      matches(instance) && options.isInstanceEnabledForProject?.(instance.instanceId) === false,
  );
  if (disabledMatches.length > 0) {
    return failure(
      agent,
      "provider_disabled",
      `Provider instance ${disabledMatches[0]?.instanceId ?? "(unknown)"} is disabled for this project; ` +
        `enable it in the project's provider settings or pick another contact.`,
    );
  }
  if (capablePool.length === 0) {
    return failure(
      agent,
      "no_capable_provider",
      `No capable provider instance for contact ${agent.key}: no orchestration-capable, healthy instance is registered.`,
    );
  }
  if (enabledPool.length === 0) {
    return failure(
      agent,
      "provider_disabled",
      `Every capable provider instance is disabled for this project; enable one in the project's provider settings.`,
    );
  }
  return failure(
    agent,
    "no_capable_provider",
    `No capable provider instance for contact ${agent.key}: no enabled instance serves model ` +
      `${preferredModel ?? "(default)"} on driver ${driver ?? "(any)"} and no fallback driver has models.`,
  );
};

/**
 * Resolve one contact's dispatch target. Mirrors resolveTargetRechecking: a
 * no_capable_provider refusal re-probes the preferred instance once (background
 * agents miss foreground-only health probes) and retries before giving up.
 */
export const resolveDispatchTarget = (
  agent: HqAgentSetting,
  instances: ReadonlyArray<HqDispatchInstance>,
  options: HqDispatchOptions = {},
): HqDispatchResolution => {
  const first = resolveOnce(agent, instances, options);
  if (first.ok || first.code !== "no_capable_provider" || options.refreshInstances === undefined) {
    return first;
  }
  const driver = preferredDriver(
    agent,
    instances.filter((instance) => instance.enabled),
    agent.model.trim() === "" ? undefined : agent.model.trim(),
  );
  const refreshTarget =
    instances.find((instance) => instance.driver === driver)?.instanceId ??
    instances[0]?.instanceId;
  if (refreshTarget === undefined) return first;
  const refreshed = options.refreshInstances(refreshTarget);
  return resolveOnce(agent, refreshed, options);
};

/**
 * Group capability dispatch (AC-02): first admitted contact whose capabilityTags carry the
 * capability, in registry order, resolved via resolveDispatchTarget. Propagates the first
 * tagged contact's failure when none resolves, so the room log shows why.
 */
export const resolveCapabilityDispatch = (
  agents: ReadonlyArray<HqAgentSetting>,
  instances: ReadonlyArray<HqDispatchInstance>,
  options: HqCapabilityDispatchOptions,
): HqCapabilityDispatchResult => {
  const tagged = agents.filter(
    (agent) =>
      agent.admission !== "pending" && (agent.capabilityTags ?? []).includes(options.capability),
  );
  const firstTagged = tagged[0];
  if (firstTagged === undefined) {
    // No contact to name: the record belongs to "system", like other automation rows.
    return {
      ok: false,
      agentKey: "system",
      code: "no_capable_provider",
      message: `No contact carries capability "${options.capability}"; add the tag to a contact or pick another subtask kind.`,
    };
  }
  let firstFailure: HqDispatchFailure | undefined;
  for (const agent of tagged) {
    const resolution = resolveDispatchTarget(agent, instances, options);
    if (resolution.ok) return resolution;
    firstFailure ??= resolution;
  }
  return firstFailure ?? failure(firstTagged, "no_capable_provider", "No tagged contact resolved.");
};
