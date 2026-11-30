// Widen: scan a block range on Base Sepolia for ANY USDC transfer touching
// the payer (either direction) to recover the two settlement txs.
const RPC = "https://sepolia.base.org";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PAYER = "0xe00ecb51e1ba79731e78d443a90e3ad200107c4b";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const topicFor = (addr) => "0x000000000000000000000000" + addr.replace(/^0x/i, "").toLowerCase();

async function rpc(method, params) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json();
  if (body.error) throw new Error(method + " " + JSON.stringify(body.error));
  return body.result;
}

// eth_getLogs over the payer's USDC Transfer logs, from a bit before the
// recorded blocks to a bit after — both directions, any amount.
const fromBlock = 65595120, toBlock = 65595319;
const queryFrom = {
  address: USDC,
  fromBlock: "0x" + fromBlock.toString(16),
  toBlock: "0x" + toBlock.toString(16),
  topics: [TRANSFER_TOPIC, topicFor(PAYER)],
};
const queryTo = {
  address: USDC,
  fromBlock: "0x" + fromBlock.toString(16),
  toBlock: "0x" + toBlock.toString(16),
  topics: [TRANSFER_TOPIC, null, topicFor(PAYER)],
};
const logs = await rpc("eth_getLogs", [queryFrom]);
const logs2 = await rpc("eth_getLogs", [queryTo]);
console.log("transfers FROM payer:", logs.length, "| TO payer:", logs2.length);
for (const log of [...logs, ...logs2]) {
  const amount = BigInt(log.data);
  console.log(`block ${parseInt(log.blockNumber, 16)} tx ${log.transactionHash} amount ${amount} (${Number(amount) / 1e6} USDC) topics[2]=${log.topics[2]}`);
}
