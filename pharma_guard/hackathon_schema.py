from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Sequence, TypedDict


RiskLabel = str
Severity = str
Phenotype = str

ALLOWED_RISK_LABELS = {"Safe", "Adjust Dosage", "Toxic", "Ineffective", "Unknown"}
ALLOWED_SEVERITIES = {"none", "low", "moderate", "high", "critical"}
ALLOWED_PHENOTYPES = {"PM", "IM", "NM", "RM", "URM", "Unknown"}

DRUG_PRIMARY_GENE_MAP = {
    "CLOPIDOGREL": "CYP2C19",
    "CODEINE": "CYP2D6",
    "WARFARIN": "CYP2C9",
    "SIMVASTATIN": "SLCO1B1",
    "AZATHIOPRINE": "TPMT",
    "FLUOROURACIL": "DPYD",
}


class VariantOut(TypedDict):
    rsid: str
    genotype: str
    chromosome: str
    position: str


class RiskAssessmentOut(TypedDict):
    risk_label: RiskLabel
    confidence_score: float
    severity: Severity


class PharmacogenomicProfileOut(TypedDict):
    primary_gene: str
    diplotype: str
    phenotype: Phenotype
    detected_variants: List[VariantOut]


class ClinicalRecommendationOut(TypedDict):
    action: str
    guideline_source: str


class LLMExplanationOut(TypedDict):
    summary: str
    mechanism: str


class QualityMetricsOut(TypedDict):
    vcf_parsing_success: bool
    total_variants_analyzed: int


class HackathonOutput(TypedDict):
    patient_id: str
    drug: str
    timestamp: str
    risk_assessment: RiskAssessmentOut
    pharmacogenomic_profile: PharmacogenomicProfileOut
    clinical_recommendation: ClinicalRecommendationOut
    llm_generated_explanation: LLMExplanationOut
    quality_metrics: QualityMetricsOut


def _norm_risk_label(value: Any) -> RiskLabel:
    v = str(value or "").strip()
    return v if v in ALLOWED_RISK_LABELS else "Unknown"


def _norm_severity(value: Any) -> Severity:
    v = str(value or "").strip().lower()
    return v if v in ALLOWED_SEVERITIES else "low"


def _norm_phenotype(value: Any) -> Phenotype:
    v = str(value or "").strip().upper()
    if v == "UM":
        v = "URM"
    return v if v in ALLOWED_PHENOTYPES else "Unknown"


def _safe_float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _safe_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _extract_variants(raw_vcf_data: Any) -> List[Dict[str, Any]]:
    if isinstance(raw_vcf_data, list):
        return [v for v in raw_vcf_data if isinstance(v, dict)]
    if isinstance(raw_vcf_data, dict):
        for key in ("variants", "detected_variants", "records"):
            val = raw_vcf_data.get(key)
            if isinstance(val, list):
                return [v for v in val if isinstance(v, dict)]
    return []


def _filter_variants_for_drug(drug_upper: str, variants: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    # Hackathon constraint: CLOPIDOGREL detected_variants must be CYP2C19-only.
    if drug_upper == "CLOPIDOGREL":
        return [v for v in variants if str(v.get("gene", "")).upper() == "CYP2C19"]
    return list(variants)


def format_hackathon_json(
    patient_id: str,
    drug: str,
    raw_vcf_data: Any,
    cpic_result: Dict[str, Any],
    llm_response: Dict[str, Any],
) -> HackathonOutput:
    """
    Build strict hackathon JSON payload with no extra top-level keys.
    """
    drug_upper = str(drug or "").strip().upper()
    now_iso = datetime.now(timezone.utc).isoformat()

    all_variants = _extract_variants(raw_vcf_data)
    filtered_variants = _filter_variants_for_drug(drug_upper, all_variants)
    variant_out: List[VariantOut] = [
        {
            "rsid": str(v.get("rsid", "Unknown")),
            "genotype": str(v.get("genotype", "./.")),
            "chromosome": str(v.get("chromosome", "")),
            "position": str(v.get("position", "")),
        }
        for v in filtered_variants
    ]

    if isinstance(raw_vcf_data, dict):
        parsing_success = bool(raw_vcf_data.get("vcf_parsing_success", True))
        total_variants = _safe_int(raw_vcf_data.get("total_variants_analyzed", len(all_variants)), len(all_variants))
    else:
        parsing_success = True
        total_variants = len(all_variants)

    primary_gene = str(
        cpic_result.get("gene")
        or cpic_result.get("primary_gene")
        or DRUG_PRIMARY_GENE_MAP.get(drug_upper, "Unknown")
    )

    payload: HackathonOutput = {
        "patient_id": str(patient_id),
        "drug": drug_upper,
        "timestamp": now_iso,
        "risk_assessment": {
            "risk_label": _norm_risk_label(cpic_result.get("label") or cpic_result.get("risk_label")),
            "confidence_score": _safe_float(cpic_result.get("confidence_score"), 0.0),
            "severity": _norm_severity(cpic_result.get("severity")),
        },
        "pharmacogenomic_profile": {
            "primary_gene": primary_gene,
            "diplotype": str(cpic_result.get("diplotype", "*1/*1")),
            "phenotype": _norm_phenotype(cpic_result.get("phenotype")),
            "detected_variants": variant_out,
        },
        "clinical_recommendation": {
            "action": str(cpic_result.get("recommendation") or cpic_result.get("action") or ""),
            "guideline_source": str(cpic_result.get("guideline_source") or cpic_result.get("cpic_source") or "CPIC"),
        },
        "llm_generated_explanation": {
            "summary": str(llm_response.get("summary", "")),
            "mechanism": str(llm_response.get("mechanism", "")),
        },
        "quality_metrics": {
            "vcf_parsing_success": parsing_success,
            "total_variants_analyzed": total_variants,
        },
    }
    return payload
