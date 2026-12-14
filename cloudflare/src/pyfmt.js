// Python-compatible number formatting (correctly rounded, round-half-even on exact ties),
// so the JS port produces exactly the same texts as the Python reference implementation.
function exactDigits(x) { // exact decimal expansion of |x| as [intPart, fracPart]
  const s = Math.abs(x).toFixed(100);
  const [a, b = ""] = s.split(".");
  return [a, b];
}
function roundStr(intPart, frac, d) {
  // round decimal string intPart.frac to d fractional digits, half-even
  let keep = intPart + frac.slice(0, d).padEnd(d, "0");
  const rest = frac.slice(d);
  let up = false;
  if (rest.length && rest[0] > "5") up = true;
  else if (rest[0] === "5") {
    if (/[1-9]/.test(rest.slice(1))) up = true;
    else up = Number(keep[keep.length - 1]) % 2 === 1;
  }
  if (up) {
    const arr = keep.split("");
    let i = arr.length - 1;
    while (i >= 0) { if (arr[i] === "9") { arr[i] = "0"; i--; } else { arr[i] = String(Number(arr[i]) + 1); break; } }
    if (i < 0) arr.unshift("1");
    keep = arr.join("");
  }
  const ip = keep.slice(0, keep.length - d).replace(/^0+(?=\d)/, "") || "0";
  return d ? ip + "." + keep.slice(keep.length - d) : ip;
}
/** Python f"{x:.{d}f}" */
export function fixed(x, d) {
  if (!Number.isFinite(x)) return x > 0 ? "inf" : x < 0 ? "-inf" : "nan";
  const [a, b] = exactDigits(x);
  const r = roundStr(a, b, d);
  const neg = x < 0 || Object.is(x, -0);
  return (neg && /[1-9]/.test(r) ? "-" : neg && Object.is(x, -0) ? "-" : neg ? "-" : "") + r;
}
/** Python round(x, d) */
export const round = (x, d) => Number(fixed(x, d));
/** Python f"{x:.0%}" */
export const pct = (x, d = 0) => fixed(x * 100, d) + "%";
/** Python f"{x:+.0%}" */
export const spct = (x, d = 0) => (x >= 0 || Object.is(x, 0) ? "+" : "") + pct(x, d);
/** Python repr/str of a float */
export function fstr(x) {
  if (!Number.isFinite(x)) return x > 0 ? "inf" : x < 0 ? "-inf" : "nan";
  if (Number.isInteger(x) && Math.abs(x) < 1e16) return x.toFixed(1);
  const a = Math.abs(x);
  if (a < 1e-4 || a >= 1e16) {
    let [m, e] = x.toExponential().split("e");
    const sign = e[0] === "-" ? "-" : "+";
    e = e.replace(/^[+-]/, "").padStart(2, "0");
    return `${m}e${sign}${e}`;
  }
  return String(x);
}
/** Python str() for a value of known schema type */
export const pstr = (x, type) => (type === "float" ? fstr(Number(x)) : type === "bool" ? (x ? "True" : "False") : String(x));
/** Python f"{x:g}" */
export function g(x, p = 6) {
  if (!Number.isFinite(x)) return x > 0 ? "inf" : x < 0 ? "-inf" : "nan";
  if (x === 0) return Object.is(x, -0) ? "-0" : "0";
  // exponent after rounding to p significant digits
  let e = Math.floor(Math.log10(Math.abs(x)));
  let m = fixed(Math.abs(x) / 10 ** e, p - 1); // approximate; fix by exact path below
  // exact path: use exact digits of |x|
  const [ip, fp] = exactDigits(x);
  const all = (ip === "0" ? "" : ip) + fp;
  const lead = ip === "0" ? fp.search(/[1-9]/) : -1;
  e = ip === "0" ? -(lead + 1) : ip.length - 1;
  const digitsStart = ip === "0" ? lead : 0;
  const sig = (ip === "0" ? fp : ip + fp).slice(digitsStart);
  m = roundStr(sig[0], sig.slice(1), p - 1);
  if (m.startsWith("10")) { e += 1; m = roundStr("1", "0".repeat(p), p - 1); }
  void all;
  const sign = x < 0 ? "-" : "";
  if (e < -4 || e >= p) {
    const mm = m.includes(".") ? m.replace(/\.?0+$/, "") : m;
    return `${sign}${mm}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`;
  }
  const s = fixed(Math.abs(x), Math.max(0, p - 1 - e));
  return sign + (s.includes(".") ? s.replace(/\.?0+$/, "") : s);
}
