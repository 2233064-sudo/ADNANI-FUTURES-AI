"""Filter framework.

Every filter is an independent, measurable unit:
  * directional filters vote +1 (bull) / -1 (bear) / 0 with a strength in [0,1];
  * any filter may *block* a direction (e.g. RSI overbought blocks LONG);
  * filters that lack trustworthy data return NO_DATA (never fabricated values);
  * exceptions are captured as ERROR so one filter can never break the engine.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Callable

OK, NO_DATA, ERROR, DISABLED = "OK", "NO_DATA", "ERROR", "DISABLED"

# Parameters shared by every filter
COMMON_SCHEMA: dict[str, dict] = {
    "weight": {"type": "float", "min": 0.0, "max": 5.0, "default": 1.0, "help": "Weight in the directional score"},
    "required": {"type": "bool", "default": False, "help": "Signal is rejected unless this filter confirms the direction"},
}


@dataclass
class FilterResult:
    filter_id: str
    name: str
    status: str = OK
    vote: int = 0                 # +1 bull, -1 bear, 0 neutral
    strength: float = 0.0         # 0..1
    blocks: list[str] = field(default_factory=list)   # 'LONG' / 'SHORT'
    reason: str = ""
    metrics: dict[str, Any] = field(default_factory=dict)
    weight: float = 0.0
    required: bool = False
    directional: bool = True
    contribution: float = 0.0     # filled by engine (signed, weight*vote*strength)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["metrics"] = {k: (round(v, 6) if isinstance(v, float) else v) for k, v in self.metrics.items()}
        return d


class NoData(Exception):
    """Raised by a filter when the data it needs is missing/insufficient."""


@dataclass
class FilterSpec:
    filter_id: str
    name: str
    name_fa: str
    category: str
    directional: bool
    schema: dict[str, dict]
    func: Callable[..., FilterResult]
    description: str = ""
    default_enabled: bool = True

    def full_schema(self) -> dict[str, dict]:
        s = dict(COMMON_SCHEMA)
        s.update(self.schema)
        return s

    def defaults(self) -> dict[str, Any]:
        return {k: v["default"] for k, v in self.full_schema().items()}


REGISTRY: dict[str, FilterSpec] = {}


def register(filter_id: str, name: str, name_fa: str, category: str, schema: dict[str, dict],
             directional: bool = True, description: str = "", default_enabled: bool = True,
             default_weight: float | None = None):
    def deco(fn):
        sch = dict(schema)
        if default_weight is not None:
            sch["weight"] = dict(COMMON_SCHEMA["weight"], default=default_weight)
        REGISTRY[filter_id] = FilterSpec(filter_id, name, name_fa, category, directional, sch, fn,
                                         description, default_enabled)
        return fn
    return deco


def validate_params(spec: FilterSpec, params: dict[str, Any], partial: bool = True) -> dict[str, Any]:
    """Validate and coerce parameter values against the filter schema. Raises ValueError."""
    schema = spec.full_schema()
    out: dict[str, Any] = {}
    for key, raw in params.items():
        if key not in schema:
            raise ValueError(f"unknown parameter '{key}' for filter '{spec.filter_id}'")
        out[key] = coerce(schema[key], raw, key)
    if not partial:
        for key, s in schema.items():
            out.setdefault(key, s["default"])
    return out


def coerce(s: dict, raw: Any, key: str) -> Any:
    t = s["type"]
    try:
        if t == "bool":
            if isinstance(raw, bool):
                v: Any = raw
            elif str(raw).strip().lower() in ("1", "true", "on", "yes", "y", "فعال", "روشن"):
                v = True
            elif str(raw).strip().lower() in ("0", "false", "off", "no", "n", "غیرفعال", "خاموش", ""):
                v = False
            else:
                raise ValueError
        elif t == "int":
            f = float(raw)
            if f != int(f):
                raise ValueError
            v = int(f)
        elif t == "float":
            v = float(raw)
            if v != v or v in (float("inf"), float("-inf")):
                raise ValueError
        elif t == "choice":
            v = str(raw).strip()
            if v not in s["choices"]:
                raise ValueError
        elif t == "list":
            items = raw if isinstance(raw, list) else [x for x in str(raw).replace(" ", ",").split(",") if x]
            v = [str(x).strip() for x in items]
        else:
            raise ValueError
    except (TypeError, ValueError):
        raise ValueError(f"invalid value for '{key}': {raw!r} (expected {t}{' ' + str(s.get('choices')) if t == 'choice' else ''})")
    if t in ("int", "float"):
        if "min" in s and v < s["min"]:
            raise ValueError(f"'{key}' must be >= {s['min']}")
        if "max" in s and v > s["max"]:
            raise ValueError(f"'{key}' must be <= {s['max']}")
    return v
