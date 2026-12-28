// Read-only diagnostic for KuCoin Classic Futures funding-history response shape.
// Makes public GET requests only. Never accesses account data or places orders.
const base = "https://api-futures.kucoin.com";
const end = Date.now();
const weekStart = end - 7 * 24 * 60 * 60 * 1000;

function summarizeData(data) {
  if (Array.isArray(data)) {
    return { type: "array", length: data.length, firstRowKeys: data[0] && typeof data[0] === "object" ? Object.keys(data[0]) : [], firstRow: data[0] ?? null };
  }
  if (data && typeof data === "object") {
    const keys = Object.keys(data);
    const nestedArrays = Object.fromEntries(keys.filter((key) => Array.isArray(data[key])).map((key) => [key, {
      length: data[key].length, firstRowKeys: data[key][0] && typeof data[key][0] === "object" ? Object.keys(data[key][0]) : [], firstRow: data[key][0] ?? null
    }]));
    return { type: "object", keys, nestedArrays };
  }
  return { type: data === null ? "null" : typeof data, value: data ?? null };
}

async function probe(symbol, from, to, label) {
  const url = new URL("/api/v1/contract/funding-rates", base);
  url.search = new URLSearchParams({ symbol, from: String(from), to: String(to) }).toString();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const raw = await response.text();
    let body;
    try { body = JSON.parse(raw); }
    catch {
      console.log(JSON.stringify({ label, symbol, httpStatus: response.status, parse: "non-json", bodyPrefix: raw.slice(0, 300) }));
      return;
    }
    console.log(JSON.stringify({ label, symbol, from, to, httpStatus: response.status, code: body?.code ?? null, message: body?.msg ?? null, data: summarizeData(body?.data) }));
  } catch (error) {
    console.log(JSON.stringify({ label, symbol, error: String(error?.message ?? error) }));
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
}

// Broad control windows, matching the successful initial diagnostic.
for (const symbol of ["BANKUSDTM", "ONDOUSDTM", "BARDUSDTM", "TAOUSDTM"]) {
  await probe(symbol, weekStart, end, "7d-control");
}

// Short incremental windows resembling the active tracker's next-candle requests.
// BANK's latest active signal is 5m; ONDO's is 1h.
const now = Date.now();
const end5m = Math.floor(now / 300000) * 300000 - 300000;
const end1h = Math.floor(now / 3600000) * 3600000 - 3600000;
await probe("BANKUSDTM", end5m - 70 * 60000, end5m, "bank-70m-incremental");
await probe("ONDOUSDTM", end1h - 2 * 3600000, end1h, "ondo-2h-incremental");
