import { CodeBlock } from "@/components/developers/code-block";
import { ConnectTabs } from "@/components/connect/connect-tabs";
import { PromptLibrary } from "@/components/connect/prompt-library";
import { ToolList } from "@/components/connect/tool-list";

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
  { name: "nightshift_ask_specialist", line: "Any specialist; the receipt envelope." },
  { name: "nightshift_scan_dependencies", line: "npm dependency tree; CVE chain + CVSS." },
  { name: "nightshift_compare_specialists", line: "One question, 2-5 specialists in parallel." },
  { name: "telegraph_list_intents", line: "Live intent catalogue." },
  { name: "telegraph_list_miners", line: "Miner roster + prices." },
  { name: "nightshift_list_minds", line: "Minds catalogue + readiness." },
  { name: "nightshift_get_mind_coverage", line: "A Mind's verified capabilities." },
  { name: "nightshift_create_free_investigation", line: "Full dossier, $0.00." },
  { name: "nightshift_request_intelligence", line: "Paid ask; stops at the approval gate." },
  { name: "nightshift_get_task", line: "Task record + spend ledger." },
  { name: "nightshift_get_task_evidence", line: "Signal hashes, receipts, settlements." },
  { name: "nightshift_verify_task", line: "Independent re-verification." },
  { name: "cascade_followup_engine", line: "Seed → generated questions → receipted edge list." },
  { name: "cascade_get_discoveries", line: "Discovery ledger; dated receipted findings." },
];

const CURL_SAMPLE = `curl "${
  "https://nightshift-telegraph.vercel.app/api/miner/cve"
}?query=check%20package%20express%204.17.0%20for%20vulnerabilities"`;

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

/** One numbered step: the title sits on a quiet left rail on wide screens. */
function Step({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <section className="cn-step">
      <div className="cn-step-head">
        <span className="cn-step-n">{n}</span>
        <h2 className="cn-step-title">{title}</h2>
      </div>
      <div className="cn-step-body">{children}</div>
    </section>
  );
}

export default function ConnectPage() {
  return (
    <div className="x-page mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-12">
      <header className="cn-hero">
        <div className="min-w-0">
          <p className="x-eyebrow">Connect</p>
          <h1 className="x-display-1 mt-3 text-ink">Plug NIGHTSHIFT into your agent</h1>
          <p className="mt-3 max-w-[62ch] text-[15px] leading-relaxed text-ink-soft">
            Two ways in: the remote MCP server, so your agent can discover intents, run free investigations and
            request paid intelligence through the approval gate — or the plain REST endpoints, one curl away. Reads
            are free and keyless; you pay per paid ask.
          </p>
        </div>
        <dl className="cn-facts">
          <div className="cn-fact">
            <dt>MCP transport</dt>
            <dd>Streamable HTTP</dd>
          </div>
          <div className="cn-fact">
            <dt>Reads</dt>
            <dd>Free &amp; keyless</dd>
          </div>
          <div className="cn-fact">
            <dt>Paid asks</dt>
            <dd>Approval gate</dd>
          </div>
        </dl>
      </header>

      <ConnectTabs
        mcp={
          <div className="cn-steps">
            <Step n="1" title="Server URL">
              <CodeBlock tone="ink" code={MCP_URL} title="MCP ENDPOINT — STREAMABLE HTTP" />
            </Step>
            <Step n="2" title="Add it to your client (Claude Desktop, Cursor, …)">
              <CodeBlock tone="ink" code={MCP_CONFIG} title="CLAUDE DESKTOP / CURSOR CONFIG" />
            </Step>
            <Step n="3" title="What your agent gets — twelve tools">
              <ToolList tools={TOOLS} />
            </Step>
            <p className="cn-note">
              Auth mirrors the REST API: discovery and free reads are open; paid intelligence needs the operator
              token or a wallet session, and stops at the approval gate — a tool never signs a payment.
            </p>
            <Step n="4" title="Prompt library — paste one into your agent">
              <p className="cn-lede">
                Copy one, paste into Claude Desktop or Cursor: asks, a dependency scan, a five-way compare, a
                refusal, a free investigation, a verification.
              </p>
              <PromptLibrary />
            </Step>
          </div>
        }
        api={
          <div className="cn-steps">
            <Step n="1" title="One curl">
              <CodeBlock tone="ink" code={CURL_SAMPLE} title="SHELL" />
            </Step>
            <Step n="2" title="The receipt envelope it returns">
              <CodeBlock tone="ink" code={SAMPLE_RESPONSE} title="JSON" />
              <p className="cn-caption">
                Every answer carries its verdict, the numbers, a plain-language reason and its source — a receipt,
                not a string.
              </p>
            </Step>
            <Step n="3" title="The specialist surface">
              <p className="cn-body">
                Thirty-five keyless miner endpoints are live under{" "}
                <code className="text-teal">/api/miner/&lt;slug&gt;?query=…</code>: weather and forecast, crypto,
                stock, fx and conversion, gas, grammar, CVE (with dependency-chain scans), ssl, dns, domain safety,
                ipgeo, netmonitor, site structure, threat intel, tvl, sports, academic, patent, recall, filing,
                event hazards, aircraft, hashprice, liquidity, validator, sanctions screening, package supply risk, app review signals
                and research synthesis. Browse each one&apos;s shape on the{" "}
                <a className="underline decoration-edge-strong underline-offset-2 hover:text-ink" href="/miners">Miners</a> page.
              </p>
            </Step>
          </div>
        }
      />

      <aside className="cn-costs mt-10">
        <div className="cn-costs-head">
          <p className="cn-costs-label">Costs &amp; network</p>
          <span className="cn-costs-tags">
            <span className="cn-costs-chip">Reads free</span>
            <span className="cn-costs-chip">Test USDC · Sepolia</span>
            <span className="cn-costs-chip">Approval gate</span>
          </span>
        </div>
        <p className="cn-costs-text">
          Discovery and every read are free. Paid asks settle in Telegraph test USDC, escrowed on Ethereum Sepolia
          (chain 11155111) — the node&apos;s challenge labels that rail &ldquo;Base Sepolia&rdquo;; mint tokens and
          gas ETH on the Wallet page. A paid MCP investigation always stops at the human approval gate. Live fleet
          health:{" "}
          <a href="/status">/status</a>.
        </p>
      </aside>
    </div>
  );
}
