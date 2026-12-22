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
              <ul className="mt-2 grid gap-px overflow-hidden rounded-lg border border-edge bg-edge sm:grid-cols-2">
                {TOOLS.map((t) => (
                  <li key={t.name} className="bg-panel px-3.5 py-2">
                    <code className="text-[12.5px] font-medium text-teal">{t.name}</code>
                    <span className="block text-[12px] leading-snug text-ink-soft">{t.line}</span>
                  </li>
                ))}
              </ul>
            </div>
            <p className="text-[12.5px] leading-relaxed text-ink-faint">
              Auth mirrors the REST API: discovery and free reads are open; paid intelligence needs the operator
              token or a wallet session, and stops at the approval gate — a tool never signs a payment.
            </p>
            <div>
              <p className="x-label">4 · Prompt library — paste one into your agent</p>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-soft">
                Copy one, paste into Claude Desktop or Cursor: asks, a dependency scan, a five-way compare, a
                refusal, a free investigation, a verification.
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
                Thirty-three keyless miner endpoints are live under{" "}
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
          Discovery and every read are free. Paid asks settle in Telegraph test USDC, escrowed on Ethereum Sepolia
          (chain 11155111) — the node&apos;s challenge labels that rail &ldquo;Base Sepolia&rdquo;; mint tokens and
          gas ETH on the Wallet page. A paid MCP investigation always stops at the human approval gate. Live fleet
          health:{" "}
          <a className="underline decoration-edge-strong underline-offset-2 hover:text-ink" href="/status">/status</a>.
        </p>
      </aside>
    </div>
  );
}
