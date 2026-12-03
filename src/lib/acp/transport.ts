/**
 * The ACP transport boundary: everything NIGHTSHIFT does with the Virtuals
 * ACP network goes through `AcpTransport`. Two implementations:
 *
 *   MockAcpTransport — the in-process transport that drives the vertical
 *     slice without credentials: a simulated buyer injects job.created /
 *     requirement / fund / evaluator decisions, every call NIGHTSHIFT makes
 *     is recorded, and the full provider pipeline (validation, pricing,
 *     investigation, delivery) is the REAL one. Used by tests and by the
 *     operator-facing simulate action.
 *
 *   createRealAcpTransport — the live adapter for `@virtuals-protocol/acp-node-v2`
 *     (a real dependency). It is wired ONLY when the operator sets
 *     ACP_ENABLED=true plus the three credentials (agent wallet address,
 *     Privy wallet id, signer key from the agent page's Signers tab). The
 *     import stays lazy so server bundles stay light; a real mode whose
 *     startup fails is reported honestly in the status — never a faked
 *     connection.
 */

import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import type * as AcpSdk from "@virtuals-protocol/acp-node-v2";
// Runtime (non-type) SDK imports for the session-less acts and the on-chain
// job read: the same client-safe dist subpaths the buyer rail uses.
import { EvmAcpClient } from "@virtuals-protocol/acp-node-v2/dist/clients/evmAcpClient.js";
import { ACP_CONTRACT_ADDRESSES } from "@virtuals-protocol/acp-node-v2/dist/core/constants.js";
import { createEvmNetworkContext } from "@virtuals-protocol/acp-node-v2/dist/core/chains.js";

import type { AcpEntry, AcpSessionRef, AcpTransport } from "./types";

/** Public Base RPC — reads only; no signing ever happens on this path. */
const BASE_RPC_URL = "https://mainnet.base.org";

export interface MockCall {
  op: "setBudget" | "submit" | "sendMessage";
  ref: AcpSessionRef;
  amountUsdCents?: number;
  content?: string;
}

export class MockAcpTransport implements AcpTransport {
  readonly mode = "mock" as const;
  readonly calls: MockCall[] = [];
  private handlers: { onEntry: (ref: AcpSessionRef, entry: AcpEntry) => Promise<void> } | null = null;
  /** Sessions the evaluator has not yet decided on — the mock's open state. */
  readonly openSessions = new Set<string>();
  /** The on-chain description each simulated job was created with. */
  readonly descriptions = new Map<string, string>();
  /** The on-chain job state each simulated job carries (status + budget),
   *  read by readJobOnChain — tests set these to simulate funded jobs. */
  readonly chainJobs = new Map<string, { status: number; budgetRaw: string }>();

  async start(handlers: { onEntry: (ref: AcpSessionRef, entry: AcpEntry) => Promise<void> }): Promise<void> {
    this.handlers = handlers;
  }

  async stop(): Promise<void> {
    this.handlers = null;
  }

  async setBudget(ref: AcpSessionRef, amountUsdCents: number): Promise<void> {
    this.calls.push({ op: "setBudget", ref, amountUsdCents });
  }

  async submit(ref: AcpSessionRef, deliverable: string): Promise<void> {
    this.calls.push({ op: "submit", ref, content: deliverable });
  }

  async sendMessage(ref: AcpSessionRef, content: string): Promise<void> {
    this.calls.push({ op: "sendMessage", ref, content });
  }

  diagnostics(): { connected: boolean | null; lastError: string | null } {
    return { connected: null, lastError: null };
  }

  /**
   * Simulated buyer: an incoming job. Two arrival modes — "message" (the
   * job-room requirement, the normal path) and "description" (the requirement
   * rides the createJob description because the buyer wallet is not an
   * ACP-registered agent and cannot authenticate the chat API).
   */
  async buyerJob(ref: AcpSessionRef, requirement: string, clientAddress = "0xbuyer", mode: "message" | "description" = "message"): Promise<void> {
    if (!this.handlers) throw new Error("mock transport not started");
    this.descriptions.set(`${ref.chainId}:${ref.jobId}`, requirement);
    await this.handlers.onEntry(ref, { kind: "system", event: { type: "job.created" }, clientAddress });
    if (mode === "message") {
      await this.handlers.onEntry(ref, { kind: "message", contentType: "requirement", content: requirement, clientAddress });
    }
  }

  async jobDescription(ref: AcpSessionRef): Promise<string | null> {
    return this.descriptions.get(`${ref.chainId}:${ref.jobId}`) ?? null;
  }

  async readJobOnChain(ref: AcpSessionRef): Promise<{ status: number; budgetRaw: string } | null> {
    return this.chainJobs.get(`${ref.chainId}:${ref.jobId}`) ?? null;
  }

  /** Simulated buyer funding the escrow. */
  async buyerFunded(ref: AcpSessionRef): Promise<void> {
    if (!this.handlers) throw new Error("mock transport not started");
    await this.handlers.onEntry(ref, { kind: "system", event: { type: "job.funded" } });
  }

  /** Simulated evaluator decision. */
  async evaluatorCompleted(ref: AcpSessionRef, reason = "deliverable verified"): Promise<void> {
    if (!this.handlers) throw new Error("mock transport not started");
    await this.handlers.onEntry(ref, { kind: "system", event: { type: "job.completed" } });
    void reason;
  }

  async evaluatorRejected(ref: AcpSessionRef): Promise<void> {
    if (!this.handlers) throw new Error("mock transport not started");
    await this.handlers.onEntry(ref, { kind: "system", event: { type: "job.rejected" } });
  }

  async expired(ref: AcpSessionRef): Promise<void> {
    if (!this.handlers) throw new Error("mock transport not started");
    await this.handlers.onEntry(ref, { kind: "system", event: { type: "job.expired" } });
  }

  callsOf(op: MockCall["op"]): MockCall[] {
    return this.calls.filter((c) => c.op === op);
  }
}

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

export interface AcpConfig {
  enabled: boolean;
  walletAddress: string;
  walletId: string;
  signerKey: string;
  builderCode: string;
  chainId: number;
}

export function acpConfig(): AcpConfig {
  return {
    enabled: (process.env.ACP_ENABLED ?? "").trim().toLowerCase() === "true",
    walletAddress: (process.env.ACP_PROVIDER_WALLET_ADDRESS ?? "").trim(),
    walletId: (process.env.ACP_WALLET_ID ?? "").trim(),
    signerKey: (process.env.ACP_SIGNER_PRIVATE_KEY ?? "").trim(),
    builderCode: (process.env.ACP_BUILDER_CODE ?? "").trim(),
    chainId: Number((process.env.ACP_CHAIN_ID ?? "8453").trim()) || 8453,
  };
}

export function realAcpConfigured(): boolean {
  const cfg = acpConfig();
  return Boolean(cfg.enabled && cfg.walletAddress && cfg.walletId && cfg.signerKey);
}

/**
 * Whether the v2 SDK is present and loadable in this deployment. The literal
 * specifier keeps the import analyzable: with the package in
 * `serverExternalPackages`, Next resolves it from node_modules at runtime
 * AND Vercel's file tracing ships it inside the serverless bundle (a
 * non-analyzable specifier is NOT traced — that exact gap produced
 * `sdkInstalled: false` on production while package.json listed the SDK).
 */
export async function acpSdkInstalled(): Promise<boolean> {
  try {
    const mod = (await import("@virtuals-protocol/acp-node-v2")) as Record<string, unknown>;
    return typeof mod?.AcpAgent === "function";
  } catch {
    return false;
  }
}

/**
 * Pre-flight shape check on the Privy wallet-AUTHORIZATION key, run BEFORE the
 * SDK gets it. The SDK signs every Privy wallet-API server call with this key
 * via @privy-io/node's generateAuthorizationSignature, whose importer demands
 * a base64-encoded PKCS#8 P-256 (secp256r1) private key — optionally prefixed
 * `wallet-auth:` or `wallet-api:` — and throws the opaque "Invalid wallet
 * authorization private key" for anything else. The value most often mistaken
 * here is an EVM private key (0x + 32-byte secp256k1 hex): it never decodes to
 * PKCS#8, so startup dies with an error that names nothing actionable. The
 * EVM signing key itself never leaves Privy (walletId identifies it server-
 * side); this variable must be the P-256 authorization key exported from the
 * Privy dashboard for the SAME app that owns the wallet. Only key SHAPE is
 * inspected here — the value is never logged.
 */
export function assertPrivyAuthorizationKeyShape(key: string): void {
  const stripped = key.replace(/^wallet-auth:/, "").replace(/^wallet-api:/, "").trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(stripped)) {
    throw new Error(
      "ACP_SIGNER_PRIVATE_KEY holds an EVM-style hex private key, but the ACP SDK needs the Privy wallet-AUTHORIZATION key: a base64 PKCS#8 P-256 key exported from the Privy dashboard (register its public key as the app's wallet-authorization key). The EVM key stays inside Privy — it is never set here.",
    );
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(stripped, "base64");
  } catch {
    throw new Error(
      "ACP_SIGNER_PRIVATE_KEY is not valid base64 — set the Privy wallet-AUTHORIZATION key (base64 PKCS#8 P-256 from the Privy dashboard).",
    );
  }
  // The exact check @privy-io/node performs: PKCS#8 DER for a P-256 key always
  // carries the 04 20 OCTET-STRING header before the 32-byte scalar. Matching
  // it here means the SDK never sees a key we already know it will reject.
  if (bytes.indexOf(Buffer.from([0x04, 0x20])) === -1) {
    throw new Error(
      "ACP_SIGNER_PRIVATE_KEY does not decode to a PKCS#8 P-256 private key (the 04 20 DER marker is missing) — set the Privy wallet-AUTHORIZATION key from the Privy dashboard, not an EVM private key or a random secret.",
    );
  }
}

/**
 * The live transport, wired to the ACTUAL `acp-node-v2` v0.1.15 surface
 * (verified against dist/*.d.ts, not the marketing quickstart):
 *
 *   AcpAgent.create({ evmProvider })           — NOT `{ provider }`
 *   PrivyAlchemyEvmProviderAdapter.create({
 *     chains: [base],                          — viem Chain objects
 *     walletAddress, walletId,
 *     signerPrivateKey,                        — the Privy AUTHORIZATION key
 *     builderCode?,                            — from the agent page's Signers tab
 *   })
 *   agent.on("entry", (session, entry) => ...) — entries carry their own
 *                                                onChainJobId + chainId
 *   agent.start(onConnected?)                  — SSE to api.acp.virtuals.io;
 *                                                onConnected fires when the
 *                                                stream is live
 *   session.setBudget(AssetToken.usdc(...))    — the priced acceptance act
 *   session.submit(deliverable)                — result delivery
 *
 * Only construct when `realAcpConfigured()` — the caller surfaces a visible
 * misconfiguration otherwise. The signer key signs Privy wallet-RPC server
 * calls; the EVM key never leaves Privy.
 */
export async function createRealAcpTransport(cfg: AcpConfig): Promise<AcpTransport> {
  // Fail on the key's shape HERE, with instructions, instead of inside Privy's
  // importer mid-startup with an opaque message (the moved-team incident).
  assertPrivyAuthorizationKeyShape(cfg.signerKey);
  const sdk = (await import("@virtuals-protocol/acp-node-v2")) as typeof AcpSdk;

  const provider = await sdk.PrivyAlchemyEvmProviderAdapter.create({
    // The SDK bundles its own viem (2.58.x) and types `chains` against it;
    // the repo resolves a sibling viem (2.57.x). The chain object is plain
    // data and identical at runtime — cast across the type copies.
    chains: [base] as unknown as AcpSdk.PrivyAlchemyChainConfig["chains"],
    walletAddress: cfg.walletAddress as `0x${string}`,
    walletId: cfg.walletId,
    signerPrivateKey: cfg.signerKey,
    ...(cfg.builderCode ? { builderCode: cfg.builderCode } : {}),
  });
  const agent = await sdk.AcpAgent.create({ evmProvider: provider });

  // Live sessions, bound as entries arrive and looked up by session ref for
  // later provider actions (setBudget on funding, submit on delivery).
  const sessions = new Map<string, AcpSdk.JobSession>();
  const keyOf = (ref: AcpSessionRef): string => `${ref.chainId}:${ref.jobId}`;
  type AcpHandlers = Parameters<AcpTransport["start"]>[0];
  let handlers: AcpHandlers | null = null;
  let connected = false;
  let lastError: string | null = null;

  function requireSession(ref: AcpSessionRef): AcpSdk.JobSession {
    const session = sessions.get(keyOf(ref));
    if (!session) throw new Error(`no live ACP session bound for job ${keyOf(ref)}`);
    return session;
  }

  /**
   * A session-bound act with a session-less fallback. Sessions die with the
   * process that received their SSE entry — a tick or cron running in a fresh
   * instance has the persisted job record but NO live session, and every
   * provider action (price, deliver, message) previously died on
   * `requireSession` with "no live ACP session bound". The agent's own client
   * prepares and sends the same transaction from `{ chainId, jobId }` alone,
   * so the fallback is the identical act the session would have performed
   * (setBudget → internalSetBudget, submit → internalSubmit, message →
   * agent.sendMessage). A duplicate setBudget sends the same amount again —
   * the on-chain budget is overwritten with the same value, which is benign;
   * a stranded job is not.
   */
  async function withSessionFallback<T>(
    ref: AcpSessionRef,
    viaSession: (session: AcpSdk.JobSession) => Promise<T>,
    sessionLess: () => Promise<T>,
    act: string,
  ): Promise<T> {
    const session = sessions.get(keyOf(ref));
    if (session) {
      try {
        return await viaSession(session);
      } catch (err) {
        lastError = `${new Date().toISOString()} ${act} via session failed, retrying session-less: ${(err instanceof Error ? err.message : String(err)).slice(0, 160)}`;
      }
    }
    return await sessionLess();
  }

  /**
   * The ON-CHAIN job read. The off-chain API (`session.fetchJob` →
   * `api.getJob`) races its own indexer: for a job created straight on-chain
   * by an unregistered buyer wallet it can return nothing — or a job with an
   * empty description — for a long time (in practice: forever for wallets the
   * backend never associates). The requirement rides the createJob
   * description in the CONTRACT, so read it from the chain: deterministic,
   * unauthenticated, and available the moment the transaction lands.
   */
  let chainReader: Promise<EvmAcpClient> | null = null;
  function onChainReader(): Promise<EvmAcpClient> {
    if (!chainReader) {
      chainReader = (async () => {
        const contract = ACP_CONTRACT_ADDRESSES[cfg.chainId];
        if (!contract) throw new Error(`no ACP contract address for chain ${cfg.chainId}`);
        return await EvmAcpClient.create({
          contractAddresses: { [cfg.chainId]: contract },
          provider: readOnlyAdapter() as unknown as Parameters<typeof EvmAcpClient.create>[0]["provider"],
        });
      })();
      // A failed construction must not poison every later read: drop the
      // memoized rejection so the next caller retries the build.
      chainReader.catch(() => {
        chainReader = null;
      });
    }
    return chainReader;
  }

  /** Read-only adapter: only readContract (and getBlockNumber) are exercised
   *  (EvmAcpClient.getJob). Every signing member refuses — this adapter must
   *  never sign anything. */
  function readOnlyAdapter() {
    const client = () => createPublicClient({ chain: base, transport: http(BASE_RPC_URL) });
    const refuse = (what: string) => () => Promise.reject(new Error(`the ACP chain-reader is read-only; ${what} refused`));
    return {
      providerName: "nightshift-acp-chain-reader",
      getAddress: async () => cfg.walletAddress as `0x${string}`,
      getSupportedChainIds: async () => [cfg.chainId],
      getNetworkContext: async () => createEvmNetworkContext(cfg.chainId),
      sendTransaction: refuse("sendTransaction"),
      sendCalls: refuse("sendCalls"),
      getTransactionReceipt: refuse("getTransactionReceipt"),
      readContract: async (chainId: number, params: { address: string; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) => {
        return await client().readContract({
          address: params.address as `0x${string}`,
          abi: params.abi as Parameters<ReturnType<typeof client>["readContract"]>[0]["abi"],
          functionName: params.functionName as never,
          args: (params.args ?? []) as never,
        });
      },
      getLogs: refuse("getLogs"),
      getBlockNumber: async () => await client().getBlockNumber(),
      signMessage: refuse("signMessage"),
      signTypedData: refuse("signTypedData"),
    };
  }

  return {
    mode: "real",
    async start(next) {
      handlers = next;
      agent.on("entry", (session, entry) => {
        const ref: AcpSessionRef = { chainId: Number(entry.chainId), jobId: String(entry.onChainJobId) };
        sessions.set(keyOf(ref), session);
        const mapped: AcpEntry =
          entry.kind === "message"
            ? { kind: "message", contentType: entry.contentType, content: entry.content }
            : { kind: "system", event: { type: entry.event.type } };
        handlers
          ?.onEntry(ref, mapped)
          .catch((err: unknown) => {
            lastError = `${new Date().toISOString()} ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
          });
      });
      await agent.start(() => {
        connected = true;
        // The stream is up (before session hydration finishes) — report it so
        // the persisted runtime record can be written outside this bundle.
        try {
          handlers?.onStreamState?.(true);
        } catch { /* state reporting must never break the transport */ }
      });
    },
    async stop() {
      if (connected) {
        try {
          handlers?.onStreamState?.(false);
        } catch { /* ignore */ }
      }
      connected = false;
      await agent.stop();
    },
    async setBudget(ref, amountUsdCents) {
      // Priced acceptance: the provider names the budget in USDC on Base.
      // Session-less capable — a tick in a fresh instance has no live session,
      // and stranding the acceptance on that was the unpriced-job failure.
      const amount = sdk.AssetToken.usdc(amountUsdCents / 100, ref.chainId);
      await withSessionFallback<void>(
        ref,
        (session) => session.setBudget(amount),
        async () => {
          await agent.internalSetBudget(ref.chainId, { jobId: ref.jobId, amount });
        },
        "setBudget",
      );
    },
    async submit(ref, deliverable) {
      await withSessionFallback<void>(
        ref,
        async (session) => {
          await session.submit(deliverable);
        },
        async () => {
          await agent.internalSubmit(ref.chainId, { jobId: ref.jobId, deliverable });
        },
        "submit",
      );
    },
    async sendMessage(ref, content) {
      await withSessionFallback<void>(
        ref,
        async (session) => {
          await session.sendMessage(content);
        },
        async () => {
          await agent.sendMessage(ref.chainId, ref.jobId, content);
        },
        "sendMessage",
      );
    },
    async readJobOnChain(ref) {
      // The CHAIN is the recovery authority: a setBudget revert does not say
      // what the job IS — the contract does. Deterministic, unauthenticated,
      // available the moment any transaction lands.
      try {
        const reader = await onChainReader();
        const job = await reader.getJob(cfg.chainId, ref.jobId);
        if (!job) return null;
        return { status: Number(job.status), budgetRaw: (job.budget ?? 0n).toString() };
      } catch (err) {
        lastError = `${new Date().toISOString()} on-chain job read failed for ${keyOf(ref)}: ${(err instanceof Error ? err.message : String(err)).slice(0, 160)}`;
        return null;
      }
    },
    async jobDescription(ref) {
      // ON-CHAIN first: the requirement rides the createJob description in the
      // contract — deterministic and available the moment the tx lands, for
      // any buyer wallet, from any process. The session/API read remains as
      // the fallback for chains or shapes the contract read cannot serve.
      try {
        const reader = await onChainReader();
        const job = await reader.getJob(ref.chainId, ref.jobId);
        if (job?.description) return job.description;
      } catch (err) {
        lastError = `${new Date().toISOString()} on-chain description read failed for ${keyOf(ref)}: ${(err instanceof Error ? err.message : String(err)).slice(0, 160)}`;
      }
      try {
        const session = sessions.get(keyOf(ref));
        if (!session) return null;
        const job = await session.fetchJob();
        return job?.description ?? null;
      } catch {
        return null; // both paths empty — the sweep retries; no exception here
      }
    },
    diagnostics() {
      return { connected, lastError };
    },
    async verifyRegistration() {
      // The ACP server answers agent lookups only for authenticated callers,
      // so this check runs through the LIVE transport's own client — it is
      // exactly what the network sees for this wallet.
      const detail = await agent.getAgentByWalletAddress(cfg.walletAddress);
      if (!detail) {
        return { found: false, detail: `no agent registered at ${cfg.walletAddress} is visible on the ACP server` };
      }
      const offerings = detail.offerings ?? [];
      const names = offerings.slice(0, 6).map((o) => o.name).filter(Boolean);
      return {
        found: true,
        detail: `registered agent "${detail.name}" (${detail.role ?? "agent"}${detail.isHidden ? ", hidden" : ", visible"}) — ${offerings.length} published offering(s)${names.length ? `: ${names.join(", ")}` : ""} — last active ${detail.lastActiveAt ?? "?"}`,
      };
    },
  };
}

/**
 * The transport this deployment should use: real when enabled AND fully
 * configured, mock when the provider is on without credentials (the vertical
 * slice must still run), disabled otherwise.
 */
export async function selectAcpTransport(): Promise<{ transport: AcpTransport | null; reason: string }> {
  const cfg = acpConfig();
  if (!cfg.enabled) return { transport: null, reason: "ACP_ENABLED is not set — the provider is off" };
  if (realAcpConfigured()) {
    try {
      return { transport: await createRealAcpTransport(cfg), reason: "live ACP transport started" };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { transport: null, reason: `live transport failed to start (${detail.slice(0, 160)})` };
    }
  }
  return { transport: new MockAcpTransport(), reason: "no ACP credentials configured — running the mock transport (simulated buyers only)" };
}
