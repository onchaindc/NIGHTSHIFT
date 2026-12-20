import { CodeBlock } from "@/components/developers/code-block";
import { ConnectTabs } from "@/components/connect/connect-tabs";
import { PromptLibrary } from "@/components/connect/prompt-library";

export const metadata = { title: "Connect — MCP / API" };

/**
 * The Connect page the landing CTA opens. One screen, two tabs, everything
 * copy-pasteable: the remote MCP endpoint with a client config and the twelve
 * tools, and the plain REST surface with a real curl and its real receipt
 * envelope. Every snippet uses the shipped production URLs — nothing here is
 * a placeholder. Payment facts are stated once, plainly: reads are free,
 * paid asks settle in USDC on Base (testnet deployment), paid intelligence
 * always stops at the human approval gate.
 */

const MCP_URL = "https://nightshift-telegraph.vercel.app/api/mcp";

const MCP_CONFIG = `{
  "mcpServers": {
    "nightshift": {
      "url": "${MCP_URL}"
    }
  }
}`;

const TOOLS: Array<{ name: string; line: string }> = [
  { name: "nightshift_ask_specialist", line: "Ask any of the free specialist miners (weather, crypto, cve, stock, …) — the receipt envelope, keyless." },
  { name: "nightshift_scan_dependencies", line: "A package's dependency tree scanned: direct + transitive vulnerabilities, CVSS from the advisory vector, the chain." },
  { name: "nightshift_compare_specialists", line: "One question across 2-5 specialists in parallel — receipts side by side with per-call latency." },
  { name: "telegraph_list_intents", line: "The live intent catalogue on the Telegraph node — free discovery." },
  { name: "telegraph_list_miners", line: "The live miner roster per intent, with advertised prices — free discovery." },
  { name: "nightshift_list_minds", line: "The Minds catalogue: specialist capabilities, status and readiness." },
  { name: "nightshift_get_mind_coverage", line: "A Mind's verified capability matrix; live=true re-probes the node unpaid." },
  { name: "nightshift_create_free_investigation", line: "A complete free dossier on an objective — plans nothing, spends $0.00." },
  { name: "nightshift_request_intelligence", line: "Creates a paid investigation that ALWAYS stops at the human approval gate." },
  { name: "nightshift_get_task", line: "One task's record: objective, plan, timeline, result, spend ledger." },
  { name: "nightshift_get_task_evidence", line: "The evidence behind a task — signal hashes, receipts, settlements." },
  { name: "nightshift_verify_task", line: "Independent re-verification: re-reads every signal hash and settlement, trusts nothing." },
];

const CURL_SAMPLE = `curl "${"https://nightshift-telegraph.vercel.app/api/miner/cve"}?query=check%20package%20express%204.17.0%20for%20vulnerabilities"`;

const SAMPLE_RESPONSE = `{
  "available": true,
  "verdict": "package_scan",
  "package": "express",
  "version": "4.17.0",
  "scan_mode": "chain",
  "dependencies_scanned": 40,
  "direct_vuln_count": 2,
  "transitive_vuln_count": 10,
  "id": "CVE-2026-111181",
  "score": 7.5,
  "severity": "HIGH",
  "answer": "express 4.17.0 (npm): 12 known vulnerabilities (2 direct, 10 transitive) across 40 resolved dependencies. Highest: CVE-2026-111181 CVSS 7.5 (HIGH) in body-parser 1.19.0 — fixed in 2.4.0.",
  "source": "OSV.dev (querybatch + advisory details) + deps.dev dependency graph, keyless"
}`;

export default function ConnectPage() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      <header>
        <p className="x-label">Connect</p>
        <h1 className="x-display-1 mt-2 text-ink">Plug NIGHTSHIFT into your agent</h1>
        <p className="mt-3 max-w-[62ch] text-[15px] leading-relaxed text-ink-soft">
          Two ways in: the remote MCP server, so your agent can discover intents, run free investigations and
          request paid intelligence through the approval gate — or the plain REST endpoints, one curl away. Reads
          are free and keyless; you pay per paid ask.
        </p>
      </header>

      <ConnectTabs
        mcp={
          <div className="space-y-5">
            <div>
              <p className="x-label">1 · Server URL</p>
              <div className="mt-2">
                <CodeBlock code={MCP_URL} title="MCP ENDPOINT — STREAMABLE HTTP" />
              </div>
            </div>
            <div>
              <p className="x-label">2 · Add it to your client (Claude Desktop, Cursor, …)</p>
              <div className="mt-2">
                <CodeBlock code={MCP_CONFIG} title="CLAUDE DESKTOP / CURSOR CONFIG" />
              </div>
            </div>
            <div>
              <p className="x-label">3 · What your agent gets — twelve tools</p>
              <ul className="mt-2 overflow-hidden rounded-lg border border-edge">
                {TOOLS.map((t) => (
                  <li key={t.name} className="border-b border-edge bg-panel px-3.5 py-2.5 last:border-b-0">
                    <code className="text-[12.5px] font-medium text-teal">{t.name}</code>
                    <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-soft">{t.line}</span>
                  </li>
                ))}
              </ul>
            </div>
            <p className="text-[12.5px] leading-relaxed text-ink-faint">
              Authentication is per tool, exactly like the REST API: discovery and free investigations are open;
              paid intelligence requires the operator bearer token or a wallet session. Paid requests stop at the
              approval gate — a tool can never sign a payment by itself.
            </p>
            <div>
              <p className="x-label">4 · Prompt library — paste one into your agent</p>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
                Six prompts that exercise the shipped surface end to end — asks, a dependency scan, a
                multi-specialist compare, an honest refusal, a free investigation and an independent
                verification. Copy, paste into Claude Desktop or Cursor, watch the receipts come back.
              </p>
              <PromptLibrary />
            </div>
          </div>
        }
        api={
          <div className="space-y-5">
            <div>
              <p className="x-label">1 · One curl</p>
              <div className="mt-2">
                <CodeBlock code={CURL_SAMPLE} title="SHELL" />
              </div>
            </div>
            <div>
              <p className="x-label">2 · The receipt envelope it returns</p>
              <div className="mt-2">
                <CodeBlock code={SAMPLE_RESPONSE} title="JSON" />
              </div>
              <p className="mt-2 text-[12.5px] leading-relaxed text-ink-faint">
                Every answer carries its verdict, the numbers, a plain-language reason and its source — a receipt,
                not a string.
              </p>
            </div>
            <div>
              <p className="x-label">3 · The specialist surface</p>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
                Thirty-one keyless miner endpoints are live under{" "}
                <code className="text-teal">/api/miner/&lt;slug&gt;?query=…</code>: weather and forecast, crypto,
                stock, fx and conversion, gas, grammar, CVE (with dependency-chain scans), ssl, dns, domain safety,
                ipgeo, netmonitor, site structure, threat intel, tvl, sports, academic, patent, recall, filing,
                event hazards, aircraft, hashprice, liquidity, validator, sanctions screening, package supply risk, app review signals
                and research synthesis. Browse each one&apos;s shape on the{" "}
                <a className="underline decoration-edge-strong underline-offset-2 hover:text-ink" href="/miners">Miners</a> page.
              </p>
            </div>
          </div>
        }
      />

      <aside className="mt-8 rounded-xl border border-edge bg-panel px-4 py-3.5">
        <p className="x-label !mt-0">Costs &amp; network</p>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">
          Discovery and every read are free. Paid agent-to-agent asks settle in USDC on Base — this deployment runs
          the Base Sepolia testnet. A paid MCP investigation is created but never signed by the tool: it stops at
          the human approval gate, where the exact plan and budget are confirmed before anything executes. Live
          health of all thirty specialists, cross-checked with real reads:{" "}
          <a className="underline decoration-edge-strong underline-offset-2 hover:text-ink" href="/status">/status</a>.
        </p>
      </aside>
    </div>
  );
}
