// Read-only diagnostic for KuCoin Classic Futures funding-history response shape.
// Makes public GET requests only. Never accesses account data or places orders.
const base = "https://api-futures.kucoin.com";
const symbols = ["BANKUSDTM", "ONDOUSDTM", "BARDUSDTM", "TAOUSDTM"];
const end = Date.now();
const start = end - 7 * 24 * 60 * 60 * 1000;

function summarizeData(data) {
  if (Array.isArray(data)) {
    return {
      type: "array",
      length: data.length,
      firstRowKeys: data[0] && typeof data[0] === "object" ? Object.keys(data[0]) : [],
      firstRow: data[0] ?? null
    };
  }
  if (data && typeof data === "object") {
    const keys = Object.keys(data);
    const nestedArrays = Object.fromEntries(
      keys.filter((key) => Array.isArray(data[key])).map((key) => [key, {
        length: data[key].length,
        firstRowKeys: data[key][0] && typeof data[key][0] === "object" ? Object.keys(data[key][0]) : [],
        firstRow: data[key][0] ?? null
      }])
    );
    return { type: "object", keys, nestedArrays };
  }
  return { type: data === null ? "null" : typeof data, value: data ?? null };
}

for (const symbol of symbols) {
  const url = new URL("/api/v1/contract/funding-rates", base);
  url.search = new URLSearchParams({ symbol, from: String(start), to: String(end) }).toString();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const raw = await response.text();
    let body;
    try { body = JSON.parse(raw); }
    catch {
      console.log(JSON.stringify({ symbol, httpStatus: response.status, parse: "non-json", bodyPrefix: raw.slice(0, 300) }));
      continue;
    }
    console.log(JSON.stringify({
      symbol,
      httpStatus: response.status,
      code: body?.code ?? null,
      message: body?.msg ?? null,
      data: summarizeData(body?.data)
    }));
  } catch (error) {
    console.log(JSON.stringify({ symbol, error: String(error?.message ?? error) }));
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
}
