from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple


CPIC_LEVEL_SCORE = {
    "A": 1.0,
    "B": 0.75,
    "C": 0.5,
    "D": 0.25,
}

CONFLICT_PENALTY = {
    ("Toxic", "Safe"): 0.15,
    ("Safe", "Toxic"): 0.15,
    ("Ineffective", "Safe"): 0.2,
    ("Safe", "Ineffective"): 0.2,
    ("Toxic", "Ineffective"): 0.35,
    ("Ineffective", "Toxic"): 0.35,
    ("Adjust Dosage", "Toxic"): 0.45,
    ("Adjust Dosage", "Ineffective"): 0.45,
    ("Toxic", "Adjust Dosage"): 0.45,
    ("Ineffective", "Adjust Dosage"): 0.45,
}


def _clamp01(value: float) -> float:
    if value < 0.0:
        return 0.0
    if value > 1.0:
        return 1.0
    return value


def _safe_float(value: Any, default: Optional[float] = None) -> Optional[float]:
    try:
        if value in (None, "", "."):
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def _normalize(value: float, max_value: float) -> float:
    if max_value <= 0:
        return 0.0
    return _clamp01(value / max_value)


def _extract_llm_confidence(llm_response: Optional[Dict[str, Any]]) -> Optional[float]:
    if not isinstance(llm_response, dict):
        return None

    for key in ("confidence_score", "confidence", "confidence_pct", "certainty"):
        raw = llm_response.get(key)
        numeric = _safe_float(raw)
        if numeric is None:
            continue
        if numeric > 1.0:
            numeric = numeric / 100.0
        return _clamp01(numeric)

    combined_text = f"{llm_response.get('summary', '')} {llm_response.get('mechanism', '')}"
    m = re.search(r"(\d{1,3}(?:\.\d+)?)\s*%", combined_text)
    if not m:
        return None
    return _clamp01(float(m.group(1)) / 100.0)


def _infer_llm_label(summary: str, mechanism: str) -> str:
    text = f"{summary} {mechanism}".lower()

    if any(tok in text for tok in ("toxicity", "toxic", "adverse", "overexposure", "bleeding")):
        return "Toxic"
    if any(tok in text for tok in ("ineffective", "reduced efficacy", "lack of effect", "subtherapeutic")):
        return "Ineffective"
    if any(tok in text for tok in ("dose adjustment", "adjust dose", "reduce dose", "increase dose")):
        return "Adjust Dosage"
    if any(tok in text for tok in ("standard dosing", "normal response", "safe")):
        return "Safe"
    return "Unknown"


def _annotation_score(variants: List[Dict[str, Any]]) -> float:
    if not variants:
        return 0.25

    rs_present = 0
    gene_present = 0
    star_from_vcf = 0

    for v in variants:
        if str(v.get("rsid", "")).startswith("rs"):
            rs_present += 1
        if str(v.get("gene", "")).strip():
            gene_present += 1

        allele_source = str(v.get("allele_source", "")).upper()
        if allele_source == "STAR":
            star_from_vcf += 1
        else:
            # Fallback: explicit STAR-like allele string still gets partial credit.
            allele = str(v.get("allele", ""))
            if allele.startswith("*"):
                star_from_vcf += 0.5

    n = float(len(variants))
    rs_ratio = rs_present / n
    gene_ratio = gene_present / n
    star_ratio = star_from_vcf / n
    return _clamp01((0.35 * rs_ratio) + (0.35 * gene_ratio) + (0.30 * star_ratio))


def _quality_score(variants: List[Dict[str, Any]]) -> float:
    quals: List[float] = []
    for v in variants:
        q = _safe_float(v.get("quality"))
        if q is not None:
            quals.append(_normalize(max(q, 0.0), 100.0))
    if not quals:
        return 0.5
    return _clamp01(sum(quals) / len(quals))


def _depth_score(variants: List[Dict[str, Any]]) -> float:
    dps: List[float] = []
    for v in variants:
        dp = _safe_float(v.get("read_depth"))
        if dp is not None and dp >= 0:
            dps.append(_normalize(dp, 120.0))
    if not dps:
        return 0.5
    return _clamp01(sum(dps) / len(dps))


def compute_q_vcf(variants: List[Dict[str, Any]], primary_gene: str) -> float:
    relevant = [v for v in variants if str(v.get("gene", "")).upper() == str(primary_gene).upper()]
    scoped = relevant if relevant else variants
    if not scoped:
        return 0.2

    annotations = _annotation_score(scoped)
    qual = _quality_score(scoped)
    depth = _depth_score(scoped)

    score = (0.4 * annotations) + (0.3 * qual) + (0.3 * depth)

    # Penalize when STAR allele is mostly inferred instead of explicitly annotated.
    explicit_star = [
        1.0 if str(v.get("allele_source", "")).upper() == "STAR" else 0.0
        for v in scoped
    ]
    if explicit_star and (sum(explicit_star) / len(explicit_star)) < 0.5:
        score -= 0.08

    return _clamp01(score)


def compute_g_cpic(risk: Dict[str, Any]) -> float:
    level = str(risk.get("cpic_level", "N/A")).upper()
    base = CPIC_LEVEL_SCORE.get(level, 0.4)

    if str(risk.get("label", "Unknown")) == "Unknown":
        base -= 0.15
    if str(risk.get("phenotype", "Unknown")) == "Unknown":
        base -= 0.15

    return _clamp01(base)


def compute_p_llm(risk_label: str, llm_response: Optional[Dict[str, Any]]) -> float:
    if not isinstance(llm_response, dict):
        return 0.6

    summary = str(llm_response.get("summary", "")).strip()
    mechanism = str(llm_response.get("mechanism", "")).strip()
    coverage = 0.0
    if summary:
        coverage += 0.45
    if mechanism:
        coverage += 0.45
    if len(summary) >= 25 and len(mechanism) >= 40:
        coverage += 0.10
    coverage = _clamp01(coverage)

    llm_label = _infer_llm_label(summary, mechanism)
    if llm_label == "Unknown":
        consistency = 0.7
    elif llm_label == risk_label:
        consistency = 1.0
    else:
        consistency = CONFLICT_PENALTY.get((risk_label, llm_label), 0.35)

    p = (0.6 * coverage) + (0.4 * consistency)

    explicit = _extract_llm_confidence(llm_response)
    if explicit is not None:
        p = (0.7 * p) + (0.3 * explicit)

    return _clamp01(p)


def calculate_hybrid_confidence(
    variants: List[Dict[str, Any]],
    risk: Dict[str, Any],
    llm_response: Optional[Dict[str, Any]] = None,
    weights: Tuple[float, float, float] = (0.40, 0.45, 0.15),
) -> float:
    w1, w2, w3 = weights
    weight_sum = w1 + w2 + w3
    if abs(weight_sum - 1.0) > 1e-9:
        w1, w2, w3 = (w1 / weight_sum, w2 / weight_sum, w3 / weight_sum)

    primary_gene = str(risk.get("gene", ""))
    q_vcf = compute_q_vcf(variants, primary_gene)
    g_cpic = compute_g_cpic(risk)
    p_llm = compute_p_llm(str(risk.get("label", "Unknown")), llm_response)

    score = (w1 * q_vcf) + (w2 * g_cpic) + (w3 * p_llm)
    return round(_clamp01(score), 2)
