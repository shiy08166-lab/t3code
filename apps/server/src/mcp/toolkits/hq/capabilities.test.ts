import { describe, expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type HqAgentSetting,
  type ServerProvider,
} from "@t3tools/contracts";

import {
  HQ_BUILT_IN_DRIVER_AFFINITY,
  resolveCapabilityDispatch,
  resolveDispatchTarget,
  type HqDispatchInstance,
} from "./capabilities.ts";

const agent = (overrides: Partial<HqAgentSetting> & { key: string }): HqAgentSetting => ({
  name: overrides.key,
  shortName: overrides.key,
  seatThreadId: ThreadId.make(`mcp:seat-${overrides.key}`),
  model: "",
  color: "#000",
  ...overrides,
});

const instance = (
  driver: string,
  models: ReadonlyArray<string>,
  overrides: Partial<HqDispatchInstance> = {},
): HqDispatchInstance => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  models: models.map((slug) => ({ slug })),
  ...overrides,
});

const codexInstance = instance("codex", ["gpt-6-astra", "gpt-6-mini"]);
const claudeInstance = instance("claudeAgent", ["MiniMax-M3.1-Flash", "claude-sonnet-5"]);
const mixedInstances = [codexInstance, claudeInstance];

const codexAgent = agent({
  key: "codex",
  model: "gpt-6-astra",
  capabilityTags: ["code", "review"],
});
const claudeAgent = agent({
  key: "claude",
  model: "MiniMax-M3.1-Flash",
  capabilityTags: ["code", "review", "reasoning"],
});
const codeOnlyCodex = agent({ key: "codex", model: "gpt-6-astra", capabilityTags: ["code"] });
const reasoningOnlyClaude = agent({
  key: "claude",
  model: "MiniMax-M3.1-Flash",
  capabilityTags: ["reasoning"],
});

describe("capability dispatch (AC-02)", () => {
  it("routes a code subtask to the code-tagged codex contact with a capability reason", () => {
    const result = resolveCapabilityDispatch([codeOnlyCodex, reasoningOnlyClaude], mixedInstances, {
      capability: "code",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.agentKey).toBe("codex");
    expect(result.providerInstanceId).toBe(ProviderInstanceId.make("codex"));
    expect(result.modelSelection).toEqual({
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-astra",
    });
    expect(result.reason).toContain('capability "code"');
    expect(result.reason).toContain("code");
  });

  it("routes a reasoning subtask to the reasoning-tagged claude contact", () => {
    const result = resolveCapabilityDispatch([codeOnlyCodex, reasoningOnlyClaude], mixedInstances, {
      capability: "reasoning",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.agentKey).toBe("claude");
    expect(result.providerInstanceId).toBe(ProviderInstanceId.make("claudeAgent"));
    expect(result.modelSelection.model).toBe("MiniMax-M3.1-Flash");
    expect(result.reason).toContain('capability "reasoning"');
  });

  it("picks the first tagged contact in registry order", () => {
    const result = resolveCapabilityDispatch([codexAgent, claudeAgent], mixedInstances, {
      capability: "code",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.agentKey).toBe("codex");
  });

  it("skips pending contacts when picking by capability", () => {
    const pending = agent({
      key: "codex",
      model: "gpt-6-astra",
      capabilityTags: ["code"],
      admission: "pending",
    });
    const result = resolveCapabilityDispatch([pending, claudeAgent], mixedInstances, {
      capability: "code",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.agentKey).toBe("claude");
  });

  it("refuses when no contact carries the capability", () => {
    const result = resolveCapabilityDispatch([codeOnlyCodex, reasoningOnlyClaude], mixedInstances, {
      capability: "review",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("no_capable_provider");
    expect(result.agentKey).toBe("system");
    expect(result.message).toContain("review");
  });

  it("propagates the first tagged contact's failure when none can resolve", () => {
    const result = resolveCapabilityDispatch([codeOnlyCodex, reasoningOnlyClaude], [], {
      capability: "code",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("no_capable_provider");
    expect(result.agentKey).toBe("codex");
  });
});

describe("mixed claude+codex group integration", () => {
  it("dispatches both subtask kinds to the correct instances in one group", () => {
    const group = [codexAgent, claudeAgent];
    const code = resolveCapabilityDispatch(group, mixedInstances, {
      capability: "code",
      roomId: "g1",
    });
    const reasoning = resolveCapabilityDispatch(group, mixedInstances, {
      capability: "reasoning",
      roomId: "g1",
    });
    expect(code.ok).toBe(true);
    expect(reasoning.ok).toBe(true);
    if (!code.ok || !reasoning.ok) return;
    expect(code.agentKey).toBe("codex");
    expect(code.providerInstanceId).toBe(ProviderInstanceId.make("codex"));
    expect(reasoning.agentKey).toBe("claude");
    expect(reasoning.providerInstanceId).toBe(ProviderInstanceId.make("claudeAgent"));
    expect(code.reason).not.toBe(reasoning.reason);
  });

  it("resolves each contact directly to its own driver instance", () => {
    const codex = resolveDispatchTarget(codexAgent, mixedInstances);
    const claude = resolveDispatchTarget(claudeAgent, mixedInstances);
    expect(codex.ok).toBe(true);
    expect(claude.ok).toBe(true);
    if (!codex.ok || !claude.ok) return;
    expect(codex.providerInstanceId).toBe(ProviderInstanceId.make("codex"));
    expect(claude.providerInstanceId).toBe(ProviderInstanceId.make("claudeAgent"));
  });
});

describe("transport gate (table-driven)", () => {
  it.each(["acp", "cli-bridge", "http"] as const)(
    "refuses the %s transport with a visible unsupported_transport hint",
    (transport) => {
      const byo = agent({ key: "byo", model: "gpt-6-astra", transport });
      const result = resolveDispatchTarget(byo, mixedInstances);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe("unsupported_transport");
      expect(result.message).toContain(transport);
      expect(result.message).toContain("phase 2");
      expect(result.message).toContain("mcp-seat");
    },
  );

  it("dispatches mcp-seat and omitted transports", () => {
    const omitted = resolveDispatchTarget(
      agent({ key: "codex", model: "gpt-6-astra" }),
      mixedInstances,
    );
    const seat = resolveDispatchTarget(
      agent({ key: "codex", model: "gpt-6-astra", transport: "mcp-seat" }),
      mixedInstances,
    );
    expect(omitted.ok).toBe(true);
    expect(seat.ok).toBe(true);
  });
});

describe("fallback chain (BVA per rung)", () => {
  it("rung 0 hit: preferred model on the affinity driver, no fallback or audit", () => {
    const result = resolveDispatchTarget(codexAgent, mixedInstances);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.modelSelection.model).toBe("gpt-6-astra");
    expect(result.fallback).toBeUndefined();
    expect(result.audit).toBeUndefined();
  });

  it("rung 0 boundary: preferred model on a non-affinity driver still hits without fallback", () => {
    const byo = agent({ key: "byo", model: "MiniMax-M3.1-Flash" });
    const result = resolveDispatchTarget(byo, mixedInstances);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.providerInstanceId).toBe(ProviderInstanceId.make("claudeAgent"));
    expect(result.fallback).toBeUndefined();
  });

  it("rung 1 hit: preferred model missing everywhere, same-driver default used with audit", () => {
    const contact = agent({ key: "codex", model: "gpt-9-ultra" });
    const result = resolveDispatchTarget(contact, [
      instance("codex", ["gpt-6-mini"]),
      claudeInstance,
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.modelSelection).toEqual({
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-mini",
    });
    expect(result.fallback?.rung).toBe("same-driver-default");
    expect(result.fallback?.from).toBe("gpt-9-ultra");
    expect(result.audit).toBeDefined();
  });

  it("rung 1 boundary: affinity driver present but model-less falls through to rung 2", () => {
    const contact = agent({ key: "codex", model: "gpt-9-ultra" });
    const result = resolveDispatchTarget(contact, [instance("codex", []), claudeInstance]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.providerInstanceId).toBe(ProviderInstanceId.make("claudeAgent"));
    expect(result.modelSelection.model).toBe("MiniMax-M3.1-Flash");
    expect(result.fallback?.rung).toBe("other-driver");
    expect(result.audit).toBeDefined();
  });

  it("rung 2 boundary: no preferred model and no affinity uses the first capable driver", () => {
    const byo = agent({ key: "byo", model: "" });
    const result = resolveDispatchTarget(byo, [claudeInstance, codexInstance]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.providerInstanceId).toBe(ProviderInstanceId.make("claudeAgent"));
    expect(result.modelSelection.model).toBe("MiniMax-M3.1-Flash");
    expect(result.fallback?.rung).toBe("other-driver");
    expect(result.fallback?.from).toBeUndefined();
    expect(result.audit).toBeDefined();
  });

  it("exhausted: empty instance list refuses no_capable_provider", () => {
    const result = resolveDispatchTarget(codexAgent, []);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("no_capable_provider");
    expect(result.message).toContain("codex");
  });

  it("exhausted: capable instances without models refuse no_capable_provider", () => {
    const result = resolveDispatchTarget(codexAgent, [
      instance("codex", []),
      instance("claudeAgent", []),
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("no_capable_provider");
  });
});

describe("fallback audit visibility", () => {
  it("writes a visible system audit row on fallback", () => {
    const contact = agent({ key: "codex", model: "gpt-9-ultra" });
    const result = resolveDispatchTarget(contact, [instance("codex", ["gpt-6-mini"])], {
      roomId: "g1",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.audit).toMatchObject({
      id: "dispatch-fallback-codex-same-driver-default",
      roomId: "g1",
      authorKey: "system",
      kind: "system",
      mentions: [],
      createdAt: 0,
      delivery: "sent",
      attention: false,
      action: "fallback",
      targetKey: "codex",
    });
    expect(result.audit?.body).toContain("gpt-9-ultra");
    expect(result.audit?.body).toContain("gpt-6-mini");
    expect(result.audit?.body).toContain("fallback");
  });

  it("audit id is deterministic so a retried dispatch never shows twice", () => {
    const contact = agent({ key: "codex", model: "gpt-9-ultra" });
    const instances = [instance("codex", ["gpt-6-mini"])];
    const first = resolveDispatchTarget(contact, instances, { roomId: "g1" });
    const second = resolveDispatchTarget(contact, instances, { roomId: "g1" });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.audit?.id).toBe(second.audit?.id);
  });

  it("no audit row when the preferred model hits", () => {
    const result = resolveDispatchTarget(codexAgent, mixedInstances);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.audit).toBeUndefined();
  });
});

describe("enablement filter", () => {
  it("does not select a project-disabled instance when an enabled one serves the model", () => {
    const disabled = new Set([ProviderInstanceId.make("codex")]);
    const result = resolveDispatchTarget(
      codexAgent,
      [
        codexInstance,
        instance("codex", ["gpt-6-astra"], { instanceId: ProviderInstanceId.make("codex-2") }),
      ],
      { isInstanceEnabledForProject: (id) => !disabled.has(id) },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.providerInstanceId).toBe(ProviderInstanceId.make("codex-2"));
    expect(result.fallback).toBeUndefined();
  });

  it("refuses provider_disabled when the only matching instance is project-disabled", () => {
    const disabled = new Set([ProviderInstanceId.make("codex")]);
    const result = resolveDispatchTarget(codexAgent, [codexInstance], {
      isInstanceEnabledForProject: (id) => !disabled.has(id),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("provider_disabled");
    expect(result.message).toContain("codex");
    expect(result.message).toContain("disabled");
  });

  it("refuses provider_disabled when every capable instance is project-disabled", () => {
    const byo = agent({ key: "byo", model: "" });
    const result = resolveDispatchTarget(byo, mixedInstances, {
      isInstanceEnabledForProject: () => false,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("provider_disabled");
    expect(result.message).toContain("Every capable provider instance");
  });

  it("does not select an instance-level disabled instance", () => {
    const result = resolveDispatchTarget(codexAgent, [
      instance("codex", ["gpt-6-astra"], { enabled: false }),
      instance("codex", ["gpt-6-astra"], { instanceId: ProviderInstanceId.make("codex-2") }),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.providerInstanceId).toBe(ProviderInstanceId.make("codex-2"));
  });

  it("instance-level disabled with no alternative refuses no_capable_provider", () => {
    const result = resolveDispatchTarget(codexAgent, [
      instance("codex", ["gpt-6-astra"], { enabled: false }),
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("no_capable_provider");
  });
});

describe("orchestration capability filter", () => {
  it("only selects orchestration-capable instances", () => {
    const result = resolveDispatchTarget(codexAgent, mixedInstances, {
      orchestrationCapableInstanceIds: new Set([ProviderInstanceId.make("claudeAgent")]),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.providerInstanceId).toBe(ProviderInstanceId.make("claudeAgent"));
    expect(result.fallback?.rung).toBe("other-driver");
  });

  it("empty capability set refuses no_capable_provider", () => {
    const result = resolveDispatchTarget(codexAgent, mixedInstances, {
      orchestrationCapableInstanceIds: new Set(),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("no_capable_provider");
  });
});

describe("recheck-once (resolveTargetRechecking semantics)", () => {
  it("re-probes once and succeeds when the refreshed list serves the model", () => {
    let calls = 0;
    const result = resolveDispatchTarget(codexAgent, [instance("codex", [])], {
      refreshInstances: (id) => {
        calls += 1;
        expect(id).toBe(ProviderInstanceId.make("codex"));
        return [instance("codex", ["gpt-6-astra"])];
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.modelSelection.model).toBe("gpt-6-astra");
    expect(calls).toBe(1);
  });

  it("does not recheck on unsupported_transport", () => {
    let calls = 0;
    const byo = agent({ key: "byo", model: "gpt-6-astra", transport: "acp" });
    const result = resolveDispatchTarget(byo, mixedInstances, {
      refreshInstances: () => {
        calls += 1;
        return mixedInstances;
      },
    });
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
  });

  it("does not recheck on provider_disabled", () => {
    let calls = 0;
    const result = resolveDispatchTarget(codexAgent, [codexInstance], {
      isInstanceEnabledForProject: () => false,
      refreshInstances: () => {
        calls += 1;
        return mixedInstances;
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("provider_disabled");
    expect(calls).toBe(0);
  });

  it("gives up after one recheck when the refreshed list still cannot serve", () => {
    let calls = 0;
    const result = resolveDispatchTarget(codexAgent, [instance("codex", [])], {
      refreshInstances: () => {
        calls += 1;
        return [instance("codex", [])];
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("no_capable_provider");
    expect(calls).toBe(1);
  });

  it("does not recheck when the preferred model already hits", () => {
    let calls = 0;
    const result = resolveDispatchTarget(codexAgent, mixedInstances, {
      refreshInstances: () => {
        calls += 1;
        return mixedInstances;
      },
    });
    expect(result.ok).toBe(true);
    expect(calls).toBe(0);
  });
});

describe("structural compatibility and affinity", () => {
  it("accepts a ServerProvider as a dispatch instance", () => {
    // The assignment compiles only if ServerProvider is structurally assignable.
    const adapt = (provider: ServerProvider): HqDispatchInstance => provider;
    expect(typeof adapt).toBe("function");
  });

  it("maps built-in contact keys to their drivers", () => {
    expect(HQ_BUILT_IN_DRIVER_AFFINITY.codex).toBe(ProviderDriverKind.make("codex"));
    expect(HQ_BUILT_IN_DRIVER_AFFINITY.claude).toBe(ProviderDriverKind.make("claudeAgent"));
    expect(HQ_BUILT_IN_DRIVER_AFFINITY.opencode).toBe(ProviderDriverKind.make("opencode"));
    expect(HQ_BUILT_IN_DRIVER_AFFINITY.dsh).toBe(ProviderDriverKind.make("dsh"));
    expect(HQ_BUILT_IN_DRIVER_AFFINITY.byo).toBeUndefined();
  });
});
