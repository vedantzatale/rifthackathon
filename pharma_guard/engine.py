"""
Universal pharmacogenomics engine for PharmaGuard.

Features:
- JSON-driven drug catalog (50+ drugs) instead of hardcoded if/else analyzers
- Genotype -> diplotype -> activity score -> phenotype pipeline
- DDGI phenoconversion (drug-drug-gene interactions)
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from parser import get_variants_by_gene
from confidence import calculate_hybrid_confidence

DATA_PATH = Path(__file__).with_name("cpic_guidelines.json")

with DATA_PATH.open("r", encoding="utf-8") as f:
    _ENGINE_DATA = json.load(f)

DRUGS: Dict[str, Dict[str, Any]] = {
    row["name"].upper(): row for row in _ENGINE_DATA.get("drug_catalog", [])
}
GENE_ACTIVITY: Dict[str, Dict[str, float]] = _ENGINE_DATA.get("gene_activity", {})
ACTIVITY_TO_PHENO: Dict[str, List[Dict[str, Any]]] = _ENGINE_DATA.get("activity_to_phenotype", {})
DDGI_RULES: Dict[str, Dict[str, Dict[str, str]]] = _ENGINE_DATA.get("ddgi_rules", {})

CPIC_GUIDELINES = {
    drug: meta.get("guideline_source", "CPIC")
    for drug, meta in DRUGS.items()
}

HOM_ALT = {"1/1", "1|1"}
HET = {"0/1", "1/0", "0|1", "1|0"}

PHENO_ORDER = ["PM", "IM", "NM", "RM", "URM"]


def _default_response() -> Dict[str, Any]:
    return {
        "label": "Unknown",
        "severity": "low",
        "phenotype": "Unknown",
        "diplotype": "*1/*1",
        "gene": "Unknown",
        "recommendation": "Insufficient genetic data. Standard dosing with clinical monitoring.",
        "confidence_score": 0.5,
        "cpic_level": "N/A",
        "activity_score_breakdown": {
            "allele_1": {"allele": "*1", "activity_value": 1.0},
            "allele_2": {"allele": "*1", "activity_value": 1.0},
            "total_activity_score": 2.0,
            "derived_phenotype": "Unknown",
        },
        "ddgi": {"applied": False, "effective_phenotype": "Unknown", "interactions": []},
        "metabolic_blockade": {"pathway_type": "active", "status": "normal_clearance"},
    }


def _normalize_med_name(name: str) -> str:
    return name.strip().upper().replace("-", "_").replace(" ", "_")


def _severity_weight(level: str) -> int:
    return {"none": 0, "low": 1, "moderate": 2, "high": 3, "critical": 4}.get(level, 1)


def _build_diplotype_and_score(variants: List[Dict[str, Any]], gene: str) -> Tuple[str, float, Dict[str, Any]]:
    gene_variants = get_variants_by_gene(variants, gene)
    if not gene_variants:
        return "*1/*1", 2.0, {
            "allele_1": {"allele": "*1", "activity_value": 1.0},
            "allele_2": {"allele": "*1", "activity_value": 1.0},
            "total_activity_score": 2.0,
        }

    alt_alleles: List[str] = []
    for v in gene_variants:
        allele = (v.get("allele") or "*1").strip()
        gt = (v.get("genotype") or "./.").strip()
        if gt in HOM_ALT:
            alt_alleles.extend([allele, allele])
        elif gt in HET:
            alt_alleles.append(allele)

    if len(alt_alleles) == 0:
        a1, a2 = "*1", "*1"
    elif len(alt_alleles) == 1:
        a1, a2 = "*1", alt_alleles[0]
    else:
        a1, a2 = alt_alleles[0], alt_alleles[1]

    activity_map = GENE_ACTIVITY.get(gene, {"*1": 1.0})
    v1 = float(activity_map.get(a1, 0.5))
    v2 = float(activity_map.get(a2, 0.5))
    total = round(v1 + v2, 2)

    if a1 == "*1" and a2 != "*1":
        diplotype = f"*1/{a2}"
    elif a2 == "*1" and a1 != "*1":
        diplotype = f"*1/{a1}"
    else:
        pair = sorted([a1, a2])
        diplotype = f"{pair[0]}/{pair[1]}"

    return diplotype, total, {
        "allele_1": {"allele": a1, "activity_value": v1},
        "allele_2": {"allele": a2, "activity_value": v2},
        "total_activity_score": total,
    }


def _activity_to_phenotype(gene: str, score: float) -> str:
    thresholds = ACTIVITY_TO_PHENO.get(gene, [])
    for row in thresholds:
        if score <= float(row.get("max", 999)):
            return row.get("phenotype", "Unknown")
    return "Unknown"


def _shift_phenotype(phenotype: str, direction: str, steps: int) -> str:
    if phenotype not in PHENO_ORDER:
        return phenotype
    idx = PHENO_ORDER.index(phenotype)
    if direction == "towards_pm":
        idx = max(0, idx - steps)
    else:
        idx = min(len(PHENO_ORDER) - 1, idx + steps)
    return PHENO_ORDER[idx]


def _apply_ddgi(
    primary_gene: str,
    baseline_phenotype: str,
    concomitant_medications: Optional[List[str]],
) -> Dict[str, Any]:
    meds = concomitant_medications or []
    effective = baseline_phenotype
    interactions: List[Dict[str, Any]] = []

    for raw_med in meds:
        med = _normalize_med_name(raw_med)
        rule = DDGI_RULES.get(med)
        if not rule:
            continue

        inhibits = rule.get("inhibits", {})
        induces = rule.get("induces", {})

        if primary_gene in inhibits:
            strength = inhibits[primary_gene]
            steps = 2 if strength == "strong" else 1
            prev = effective
            effective = _shift_phenotype(effective, "towards_pm", steps)
            interactions.append({
                "medication": raw_med.upper(),
                "gene": primary_gene,
                "effect": "inhibition",
                "strength": strength,
                "from_phenotype": prev,
                "to_phenotype": effective,
            })

        if primary_gene in induces:
            strength = induces[primary_gene]
            steps = 2 if strength == "strong" else 1
            prev = effective
            effective = _shift_phenotype(effective, "towards_urm", steps)
            interactions.append({
                "medication": raw_med.upper(),
                "gene": primary_gene,
                "effect": "induction",
                "strength": strength,
                "from_phenotype": prev,
                "to_phenotype": effective,
            })

    return {
        "applied": len(interactions) > 0,
        "effective_phenotype": effective,
        "interactions": interactions,
    }


def _risk_from_type(drug_type: str, phenotype: str) -> Tuple[str, str]:
    # Prodrug: low activation at PM/IM -> inefficacy; URM can increase toxicity.
    if drug_type == "prodrug":
        if phenotype == "PM":
            return "Ineffective", "high"
        if phenotype == "IM":
            return "Adjust Dosage", "moderate"
        if phenotype in {"RM", "URM"}:
            return "Adjust Dosage", "low"
        return "Safe", "none"

    # Active drug with narrow window: PM accumulation, URM underexposure.
    if drug_type == "active_narrow_therapeutic":
        if phenotype == "PM":
            return "Toxic", "high"
        if phenotype == "IM":
            return "Adjust Dosage", "moderate"
        if phenotype == "URM":
            return "Ineffective", "moderate"
        return "Safe", "none"

    # Toxicity-focused active drugs (e.g., SLCO1B1 statins).
    if drug_type == "active_toxicity":
        if phenotype == "PM":
            return "Toxic", "high"
        if phenotype == "IM":
            return "Adjust Dosage", "moderate"
        return "Safe", "none"

    # Clearance deficiency causes severe toxicity (TPMT/DPYD patterns).
    if drug_type == "toxic_metabolite_clearance":
        if phenotype == "PM":
            return "Toxic", "critical"
        if phenotype == "IM":
            return "Toxic", "high"
        return "Safe", "none"

    # Generic active-drug rule.
    if phenotype == "PM":
        return "Adjust Dosage", "high"
    if phenotype == "IM":
        return "Adjust Dosage", "moderate"
    if phenotype == "URM":
        return "Ineffective", "low"
    return "Safe", "none"


def _build_recommendation(drug: str, gene: str, phenotype: str, label: str, drug_type: str) -> str:
    if drug_type == "prodrug":
        if phenotype in {"PM", "IM"}:
            return (
                f"{drug}: reduced activation expected for {gene} {phenotype}. "
                "Consider alternative therapy not dependent on this pathway."
            )
        if phenotype in {"RM", "URM"}:
            return (
                f"{drug}: increased activation expected for {gene} {phenotype}. "
                "Use standard dosing with close adverse-effect monitoring."
            )
        return f"{drug}: standard dosing appropriate with routine monitoring."

    if drug_type == "toxic_metabolite_clearance":
        if phenotype == "PM":
            return (
                f"{drug}: avoid or use major dose reduction. {gene} poor metabolism can cause severe toxicity."
            )
        if phenotype == "IM":
            return (
                f"{drug}: reduce starting dose and monitor frequently due to {gene} intermediate metabolism."
            )
        return f"{drug}: standard dosing acceptable with baseline clinical monitoring."

    if label == "Toxic":
        return f"{drug}: high exposure risk with {gene} {phenotype}. Reduce dose or use an alternative."
    if label == "Ineffective":
        return f"{drug}: reduced efficacy risk with {gene} {phenotype}. Consider alternative agent."
    if label == "Adjust Dosage":
        return f"{drug}: dose adjustment recommended based on {gene} {phenotype} phenotype."
    return f"{drug}: standard dosing likely appropriate."


def _pathway_type(drug_type: str) -> str:
    if drug_type == "prodrug":
        return "prodrug_activation"
    return "active_drug_clearance"


def _blockade_status(drug_type: str, phenotype: str, label: str) -> str:
    if drug_type == "prodrug":
        if phenotype in {"PM", "IM"}:
            return "activation_blocked"
        if phenotype in {"RM", "URM"}:
            return "activation_accelerated"
        return "normal_activation"
    if label in {"Toxic", "Adjust Dosage"} and phenotype in {"PM", "IM"}:
        return "clearance_blocked"
    if label == "Ineffective" and phenotype in {"RM", "URM"}:
        return "clearance_accelerated"
    return "normal_clearance"


def get_clinical_risk(
    variants: List[Dict[str, Any]],
    drug: str,
    concomitant_medications: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """
    Universal JSON-driven engine.
    """
    drug_key = drug.upper().strip()
    drug_meta = DRUGS.get(drug_key)
    if not drug_meta:
        return _default_response()

    gene = drug_meta["gene"]
    drug_type = drug_meta.get("drug_type", "active")
    cpic_level = drug_meta.get("cpic_level", "N/A")
    guideline = drug_meta.get("guideline_source", "CPIC")

    diplotype, score, breakdown = _build_diplotype_and_score(variants, gene)
    baseline_phenotype = _activity_to_phenotype(gene, score)

    ddgi = _apply_ddgi(gene, baseline_phenotype, concomitant_medications)
    effective_phenotype = ddgi.get("effective_phenotype", baseline_phenotype)
    breakdown["derived_phenotype"] = baseline_phenotype
    breakdown["effective_phenotype"] = effective_phenotype

    label, severity = _risk_from_type(drug_type, effective_phenotype)
    recommendation = _build_recommendation(drug_key, gene, effective_phenotype, label, drug_type)
    if ddgi["applied"]:
        recommendation += " DDGI phenoconversion detected from concomitant medications."

    risk_payload = {
        "label": label,
        "severity": severity,
        "phenotype": effective_phenotype,
        "baseline_phenotype": baseline_phenotype,
        "diplotype": diplotype,
        "gene": gene,
        "recommendation": recommendation,
        "cpic_level": cpic_level,
        "guideline_source": guideline,
        "activity_score_breakdown": breakdown,
        "ddgi": ddgi,
        "metabolic_blockade": {
            "pathway_type": _pathway_type(drug_type),
            "status": _blockade_status(drug_type, effective_phenotype, label),
            "drug_type": drug_type,
        },
    }
    confidence = calculate_hybrid_confidence(variants, risk_payload, llm_response=None)

    return {
        **risk_payload,
        "confidence_score": confidence,
    }


def get_supported_drugs() -> List[str]:
    return sorted(DRUGS.keys())


def get_primary_gene(drug: str) -> Optional[str]:
    meta = DRUGS.get(drug.upper().strip())
    return None if not meta else meta.get("gene")


def compare_severity(a: str, b: str) -> str:
    return a if _severity_weight(a) >= _severity_weight(b) else b
