from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import os
import traceback
import datetime
import uuid
from typing import List, Optional, Dict
from parser import parse_vcf_file, TARGET_VARIANTS, DRUG_GENE_MAP
from engine import get_clinical_risk, CPIC_GUIDELINES, get_supported_drugs
from llm import get_explanation
from hackathon_schema import format_hackathon_json
from confidence import calculate_hybrid_confidence

app = FastAPI(title="PharmaGuard API", description="Pharmacogenomic Risk Prediction System", version="2.0")

# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
)

# Ensure upload directory exists
UPLOAD_DIR = "uploads"
MAX_VCF_SIZE = 5 * 1024 * 1024
os.makedirs(UPLOAD_DIR, exist_ok=True)

ALLOWED_SEVERITIES = {"none", "low", "moderate", "high", "critical"}
ALLOWED_PHENOTYPES = {"PM", "IM", "NM", "RM", "URM", "Unknown"}

def _normalize_severity(value: Optional[str]) -> str:
    sev = (value or "").strip().lower()
    if sev == "unknown" or not sev:
        return "low"
    return sev if sev in ALLOWED_SEVERITIES else "low"

def _normalize_phenotype(value: Optional[str]) -> str:
    pheno = (value or "").strip().upper()
    if pheno == "UM":
        pheno = "URM"
    if pheno not in ALLOWED_PHENOTYPES:
        return "Unknown"
    return pheno

async def _save_upload_file(vcf: UploadFile) -> tuple[str, bytes]:
    if not vcf.filename or not vcf.filename.endswith(".vcf"):
        raise HTTPException(status_code=400, detail="File must be a .vcf file")

    content = await vcf.read()
    if len(content) > MAX_VCF_SIZE:
        raise HTTPException(status_code=400, detail="File size exceeds 5MB limit")

    file_path = os.path.join(UPLOAD_DIR, f"{uuid.uuid4()}_{vcf.filename}")
    with open(file_path, "wb") as buffer:
        buffer.write(content)

    return file_path, content

def _cleanup_file(path: str) -> None:
    try:
        os.remove(path)
    except Exception:
        pass

# Extended drug-gene map for polypharmacy detection
EXTENDED_DRUG_GENE_MAP = {
    "CODEINE": ["CYP2D6"],
    "WARFARIN": ["CYP2C9", "VKORC1"],
    "CLOPIDOGREL": ["CYP2C19"],
    "SIMVASTATIN": ["SLCO1B1"],
    "AZATHIOPRINE": ["TPMT"],
    "FLUOROURACIL": ["DPYD"],
    "FLUOXETINE": ["CYP2D6"],  # Prozac
    "PAROXETINE": ["CYP2D6"],   # Paxil
    "RISPERIDONE": ["CYP2D6"],   # Risperdal
    "TAMOXIFEN": ["CYP2D6"],     # Breast cancer drug
    "OMEPRAZOLE": ["CYP2C19"],    # Prilosec
    "PHENYTOIN": ["CYP2C9"],      # Dilantin
    "IBUPROFEN": ["CYP2C9"],      # Advil
    "DICLOFENAC": ["CYP2C9"],     # Voltaren
}

@app.get("/")
async def root():
    return {
        "service": "PharmaGuard API",
        "version": "2.0",
        "status": "operational",
        "supported_drugs": get_supported_drugs(),
        "supported_genes": list(set([v["gene"] for v in TARGET_VARIANTS.values()])),
        "cpic_guidelines": CPIC_GUIDELINES
    }

@app.get("/health")
async def health_check():
    return {"status": "healthy", "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()}

def detect_bottlenecks(drugs: List[str], variants: List[dict]) -> List[Dict]:
    """
    Detect polypharmacy bottlenecks when multiple drugs compete for same enzyme
    """
    # Count drugs per gene
    gene_counts = {}
    drug_gene_map = {}
    
    for drug in drugs:
        drug_upper = drug.upper()
        genes = EXTENDED_DRUG_GENE_MAP.get(drug_upper, [])
        drug_gene_map[drug_upper] = genes
        for gene in genes:
            gene_counts[gene] = gene_counts.get(gene, 0) + 1
    
    # Get patient's phenotype for each gene
    gene_phenotypes = {}
    for v in variants:
        gene = v.get("gene")
        if gene and gene not in gene_phenotypes:
            # Simplified phenotype extraction - in production, use engine logic
            if v.get("genotype") in ["1/1", "1|1"]:
                gene_phenotypes[gene] = "Poor metabolizer"
            elif v.get("genotype") in ["0/1", "1/0", "0|1", "1|0"]:
                gene_phenotypes[gene] = "Intermediate metabolizer"
            else:
                gene_phenotypes[gene] = "Normal metabolizer"
    
    # Generate warnings for genes with multiple drugs
    warnings = []
    for gene, count in gene_counts.items():
        if count >= 2:
            # Find which drugs are competing
            competing_drugs = [
                drug for drug in drugs 
                if gene in drug_gene_map.get(drug.upper(), [])
            ]
            
            # Get patient's phenotype for this gene
            phenotype = gene_phenotypes.get(gene, "Unknown")
            
            # Determine severity based on count and phenotype
            severity = "moderate"
            risk_level = "medium"
            
            if count >= 3:
                severity = "critical"
                risk_level = "high"
            elif count >= 2 and phenotype in ["Poor metabolizer", "Intermediate metabolizer"]:
                severity = "high"
                risk_level = "high"
            elif count >= 2:
                severity = "moderate"
                risk_level = "medium"
            
            # Clinical note based on severity
            clinical_notes = {
                "critical": f"CRITICAL: {count} drugs competing for {gene}. This creates a severe metabolic bottleneck even in normal metabolizers. Consider alternative therapies.",
                "high": f"HIGH RISK: Multiple drugs ({count}) utilizing {gene}. Patient's {phenotype} status compounds this risk. Monitor closely.",
                "moderate": f"MODERATE RISK: {count} drugs competing for {gene}. May reduce metabolic capacity. Consider monitoring drug levels."
            }
            
            warnings.append({
                "gene": gene,
                "competing_drugs": competing_drugs,
                "count": count,
                "severity": severity,
                "risk_level": risk_level,
                "patient_phenotype": phenotype,
                "warning": f"Metabolic bottleneck detected: {count} drugs competing for {gene} enzyme",
                "clinical_note": clinical_notes.get(severity, "")
            })
    
    return warnings

@app.post("/analyze")
async def analyze(
    drug: str = Form(...),
    vcf: UploadFile = File(...),
    patient_id: Optional[str] = Form(None),
    concomitant_medications: Optional[str] = Form(None)
):
    """
    Analyze VCF file for pharmacogenomic risk associated with a specific drug.
    Returns complete JSON schema as required by RIFT 2026.
    """
    try:
        # Generate patient ID if not provided
        if not patient_id:
            patient_id = f"PATIENT_{uuid.uuid4().hex[:8].upper()}"
        concomitant_list = []
        if concomitant_medications:
            concomitant_list = [m.strip() for m in concomitant_medications.split(",") if m.strip()]

        file_path, content = await _save_upload_file(vcf)
        try:
            # Step 1: Parse VCF file
            try:
                variants = parse_vcf_file(file_path)
                parsing_success = True
                variants_count = len(variants)
            except Exception:
                variants = []
                parsing_success = False
                variants_count = 0
                print(f"Parsing error: {traceback.format_exc()}")

            # Step 2: Get clinical risk assessment
            try:
                risk = get_clinical_risk(variants, drug, concomitant_list)
            except Exception:
                risk = {
                    "label": "Unknown",
                    "severity": "unknown",
                    "phenotype": "Unknown",
                    "diplotype": "*1/*1",
                    "gene": "Unknown",
                    "recommendation": "Error in risk assessment. Please try again.",
                    "confidence_score": 0.0,
                    "cpic_level": "N/A"
                }
                print(f"Risk engine error: {traceback.format_exc()}")

            # Step 3: Get LLM explanation
            try:
                explanation = get_explanation(drug, risk['phenotype'], variants)
            except Exception:
                explanation = {
                    "summary": f"Patient exhibits {risk['phenotype']} phenotype for {drug}.",
                    "mechanism": "LLM explanation temporarily unavailable. Please refer to CPIC guidelines."
                }
                print(f"LLM error: {traceback.format_exc()}")

            # Step 3b: Deterministic hybrid confidence score (Q_vcf + G_cpic + P_llm)
            risk["confidence_score"] = calculate_hybrid_confidence(
                variants=variants,
                risk=risk,
                llm_response=explanation,
            )
        finally:
            _cleanup_file(file_path)

        # Step 4: Build strict hackathon JSON response (no extra top-level keys).
        response = format_hackathon_json(
            patient_id=patient_id,
            drug=drug,
            raw_vcf_data={
                "variants": variants,
                "vcf_parsing_success": parsing_success,
                "total_variants_analyzed": variants_count,
            },
            cpic_result=risk,
            llm_response=explanation,
        )

        return response

    except HTTPException:
        raise
    except Exception as e:
        print("CRITICAL ERROR IN API:")
        print(traceback.format_exc())
        return JSONResponse(
            status_code=500,
            content={
                "error": "Internal server error",
                "detail": str(e),
                "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
            }
        )

async def get_comprehensive_risk(variants: List[dict], primary_drug: str) -> dict:
    """
    Generate risk assessment for all 6 drugs (full panel screening)
    """
    all_drugs = ["CODEINE", "WARFARIN", "CLOPIDOGREL", "SIMVASTATIN", "AZATHIOPRINE", "FLUOROURACIL"]
    panel = {}
    
    for drug in all_drugs:
        if drug == primary_drug.upper():
            continue
        
        try:
            risk = get_clinical_risk(variants, drug)
            panel[drug] = {
                "risk_label": risk.get("label", "Unknown"),
                "severity": risk.get("severity", "unknown"),
                "gene": risk.get("gene", "Unknown"),
                "phenotype": risk.get("phenotype", "Unknown"),
                "confidence_score": risk.get("confidence_score", 0.5)
            }
        except:
            panel[drug] = {
                "risk_label": "Error",
                "severity": "unknown",
                "gene": "Unknown",
                "phenotype": "Unknown",
                "confidence_score": 0.0
            }
    
    return panel

@app.post("/analyze/batch")
async def analyze_batch(
    drugs: str = Form(...),
    vcf: UploadFile = File(...)
):
    """
    Analyze multiple drugs at once (comma-separated)
    Includes polypharmacy bottleneck detection
    """
    try:
        # Parse drug list
        drug_list = [d.strip().upper() for d in drugs.split(',')]

        file_path, content = await _save_upload_file(vcf)
        try:
            # Parse variants
            variants = parse_vcf_file(file_path)

            # Analyze each drug
            results = {}
            for drug in drug_list:
                try:
                    risk = get_clinical_risk(variants, drug, [])
                    results[drug] = {
                        "risk_label": risk.get("label", "Unknown"),
                        "severity": risk.get("severity", "unknown"),
                        "gene": risk.get("gene", "Unknown"),
                        "phenotype": risk.get("phenotype", "Unknown"),
                        "diplotype": risk.get("diplotype", "*1/*1"),
                        "recommendation": risk.get("recommendation", ""),
                        "confidence_score": risk.get("confidence_score", 0.5)
                    }
                except Exception as e:
                    results[drug] = {
                        "risk_label": "Error",
                        "severity": "unknown",
                        "gene": "Unknown",
                        "phenotype": "Unknown",
                        "diplotype": "*1/*1",
                        "recommendation": f"Error: {str(e)}",
                        "confidence_score": 0.0
                    }

            # Check for polypharmacy bottlenecks
            bottlenecks = detect_bottlenecks(drug_list, variants)
        finally:
            _cleanup_file(file_path)

        # Generate patient ID
        patient_id = f"PATIENT_{uuid.uuid4().hex[:8].upper()}"
        
        return {
            "patient_id": patient_id,
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "drugs_analyzed": drug_list,
            "results": results,
            "polypharmacy_warnings": bottlenecks,
            "quality_metrics": {
                "vcf_parsing_success": True,
                "total_variants_analyzed": len(variants),
                "file_name": vcf.filename,
                "file_size_bytes": len(content),
                "data_retention": "Zero-retention - File purged after processing"
            }
        }
        
    except HTTPException:
        raise
    except Exception as e:
        print(traceback.format_exc())
        return JSONResponse(
            status_code=500,
            content={"error": str(e)}
        )
