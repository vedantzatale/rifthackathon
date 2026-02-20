import os
import requests
import json
from typing import Dict, Any, Optional
from dotenv import load_dotenv
from rag_retrieval import GuidelineRetriever

load_dotenv()

# Initialize retriever once
retriever = GuidelineRetriever()
session = requests.Session()
_MODEL_CACHE = {}

def _clean_api_key(raw_key: str) -> str:
    cleaned = raw_key.strip().replace('"', '').replace("'", "")
    if cleaned.lower().startswith("bearer "):
        cleaned = cleaned[7:].strip()
    return cleaned

def _select_model(api_key: str, host: str) -> str:
    cached = _MODEL_CACHE.get(api_key)
    if cached:
        return cached

    try:
        models_url = f"{host}/v1beta/models?key={api_key}"
        models_res = session.get(models_url, timeout=10)
        models_res.raise_for_status()
        models_data = models_res.json()

        valid_models = [
            m["name"] for m in models_data.get("models", [])
            if "generateContent" in m.get("supportedGenerationMethods", [])
        ]

        if not valid_models:
            return ""

        target_model = next((m for m in valid_models if "flash" in m), valid_models[0])
        _MODEL_CACHE[api_key] = target_model
        return target_model
    except Exception as e:
        print(f"Model discovery failed: {e}")
        return "models/gemini-2.0-flash"

def _call_gemini(prompt: str, api_key: str):
    host = "https://generativelanguage.googleapis.com"
    target_model = _select_model(api_key, host)
    if not target_model:
        return "", "API Key has no access to any generative models."

    print(f"Auto-selected Gemini model: {target_model}")
    url = f"{host}/v1beta/{target_model}:generateContent?key={api_key}"
    payload = {"contents": [{"parts": [{"text": prompt}]}]}

    try:
        print("Sending request to Gemini...")
        response = session.post(url, json=payload, timeout=20)
        if response.status_code != 200:
            print(f"API Error {response.status_code}: {response.text}")
            return "", f"Google API Error {response.status_code}"

        data = response.json()
        content_str = (
            data.get("candidates", [{}])[0]
            .get("content", {})
            .get("parts", [{}])[0]
            .get("text", "")
        )
        if not content_str:
            return "", "Empty LLM response"

        return str(content_str), None
    except Exception as e:
        return "", str(e)

def _fetch_openfda_warning(drug: str) -> Optional[Dict[str, Any]]:
    """
    Lightweight real-time retrieval of FDA label warning sections.
    """
    drug_q = drug.strip().upper().replace(" ", "+")
    urls = [
        f"https://api.fda.gov/drug/label.json?search=openfda.generic_name:{drug_q}&limit=1",
        f"https://api.fda.gov/drug/label.json?search=openfda.brand_name:{drug_q}&limit=1",
    ]

    for url in urls:
        try:
            res = session.get(url, timeout=8)
            if res.status_code != 200:
                continue
            payload = res.json()
            result = payload.get("results", [])
            if not result:
                continue
            row = result[0]
            warnings = row.get("boxed_warning") or row.get("warnings") or row.get("warning") or []
            text = " ".join(warnings[:1]).strip() if isinstance(warnings, list) else str(warnings).strip()
            if not text:
                continue
            return {
                "source": "OpenFDA Drug Label API",
                "url": url,
                "warning_excerpt": text[:900],
            }
        except Exception as e:
            print(f"OpenFDA retrieval failed: {e}")
            continue
    return None

def _build_variant_context(variants) -> str:
    if not variants:
        return "No variant evidence provided."

    lines = []
    for v in variants[:12]:
        lines.append(
            "- rsid={rsid}, gene={gene}, allele={allele}, genotype={genotype}, function={function}".format(
                rsid=v.get("rsid", "Unknown"),
                gene=v.get("gene", "Unknown"),
                allele=v.get("allele", "Unknown"),
                genotype=v.get("genotype", "Unknown"),
                function=v.get("function", "Unknown"),
            )
        )
    return "\n".join(lines)

def get_explanation(drug, phenotype, variants):
    """
    Get LLM explanation with RAG - grounded in CPIC guidelines
    Returns structured response with separate variant and guideline citations
    """
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        return get_fallback(drug, phenotype, "Missing API Key", variants, guideline=None)
    api_key = _clean_api_key(api_key)
    
    # STEP 1: Retrieve guideline from database (RAG)
    guideline = retriever.get_guideline(drug, phenotype)
    live_fda_warning = _fetch_openfda_warning(drug)
    
    # STEP 2: Construct RAG prompt
    
    variant_block = _build_variant_context(variants)

    if guideline:
        # RAG-enhanced prompt with guideline
        fda_block = ""
        if live_fda_warning:
            fda_block = f"""
REAL-TIME FDA WARNING EXCERPT:
{live_fda_warning['warning_excerpt']}

FDA SOURCE: {live_fda_warning['source']}
"""
        prompt = f"""
You are an expert clinical pharmacogenomics specialist writing a clinically rigorous explanation.

Use STRICT evidence from:
1) CPIC guideline context below
2) Variant evidence below
3) FDA warning excerpt (if present)

CPIC GUIDELINE CONTEXT:

DRUG: {guideline['drug_name']}
GENE: {guideline['gene']}
PHENOTYPE: {guideline['phenotype_name']} ({guideline['phenotype_code']})

GUIDELINE SUMMARY: {guideline['summary']}

GUIDELINE MECHANISM: {guideline['mechanism']}

GUIDELINE RECOMMENDATION: {guideline['recommendation']}

SOURCE: {guideline['source']}

VARIANT EVIDENCE:
{variant_block}

{fda_block}

TASK:
Produce a detailed pharmacogenomic analysis for {drug} in this phenotype.
The analysis should explicitly cover:
- genotype/diplotype-to-phenotype implications
- metabolic pathway impact (activation/clearance/bioavailability)
- expected exposure or response shift (toxicity, inefficacy, dose adjustment, or safety)
- clinically relevant caution points grounded in CPIC evidence level and available FDA warning context

OUTPUT FORMAT (STRICT):
Return ONLY raw JSON with exactly two keys:
- "summary": one high-impact clinical sentence (20-35 words).
- "mechanism": detailed technical analysis in 5-9 sentences, clinically precise and evidence-grounded.

CONSTRAINTS:
- Do not use markdown, bullets, headings, or code fences.
- Do not mention that you are an AI model.
- Do not invent studies, URLs, rsIDs, genes, or recommendations outside the provided evidence.
- If evidence is missing, state uncertainty explicitly while still giving the best CPIC-aligned interpretation.
"""
    else:
        # Fallback prompt (no guideline found)
        fda_block = ""
        if live_fda_warning:
            fda_block = f"""
Use this FDA warning excerpt as ground truth:
{live_fda_warning['warning_excerpt']}
"""
        prompt = f"""
You are an expert clinical pharmacologist.
Explain why a patient with {phenotype} phenotype has altered risk for {drug}, using the variant evidence below.

VARIANT EVIDENCE:
{variant_block}

{fda_block}

OUTPUT FORMAT (STRICT):
Return ONLY raw JSON with exactly two keys:
- "summary": one concise risk summary sentence (20-35 words).
- "mechanism": a detailed explanation in 5-8 sentences describing biological mechanism, likely clinical consequence, and practical caution.

CONSTRAINTS:
- No markdown, no code fences, no extra keys.
- Be mechanistic and clinically specific.
- If data are insufficient, state what is uncertain and provide the safest CPIC-style conservative interpretation.
"""
    
    # STEP 3: Call Gemini LLM
    try:
        content_str, err = _call_gemini(prompt, api_key)

        if not content_str:
            return get_fallback(
                drug,
                phenotype,
                err or "Gemini request failed",
                variants,
                guideline=guideline,
                live_fda_warning=live_fda_warning,
            )
        
        # Clean markdown
        clean_json = content_str.strip()
        if clean_json.startswith("```json"): clean_json = clean_json[7:]
        if clean_json.startswith("```"): clean_json = clean_json[3:]
        if clean_json.endswith("```"): clean_json = clean_json[:-3]
        
        try:
            explanation = json.loads(clean_json.strip())
        except json.JSONDecodeError as e:
            return get_fallback(
                drug,
                phenotype,
                f"Invalid JSON response ({e})",
                variants,
                guideline=guideline,
                live_fda_warning=live_fda_warning,
            )
        
        # STEP 6: Add STRUCTURED citations (PROPER FIX)
        explanation = add_structured_citations(explanation, guideline, variants, live_fda_warning)
        
        print("Successfully generated explanation")
        return explanation
        
    except Exception as e:
        print(f"LLM Error: {str(e)}")
        return get_fallback(drug, phenotype, str(e), variants, guideline=guideline, live_fda_warning=live_fda_warning)

def add_structured_citations(explanation, guideline, variants, live_fda_warning=None):
    """
    Add properly structured citations to the explanation
    This creates separate sections for variants and guidelines
    """
    # Initialize citation structure
    explanation["variant_citations"] = []
    explanation["guideline_citations"] = []
    
    # Add variant citations (from VCF)
    if variants and len(variants) > 0:
        for v in variants[:10]:  # Limit to 10 variants
            explanation["variant_citations"].append({
                "rsid": v.get("rsid", "Unknown"),
                "gene": v.get("gene", "Unknown"),
                "allele": v.get("allele", "Unknown"),
                "function": v.get("function", "Unknown"),
                "genotype": v.get("genotype", "Unknown"),
                "dbSNP_url": f"https://www.ncbi.nlm.nih.gov/snp/{v.get('rsid', '')}"
            })
    
    # Add guideline citations (from RAG)
    if guideline:
        explanation["guideline_citations"].append({
            "type": "cpic_guideline",
            "source": guideline.get("source", "CPIC Guideline"),
            "url": guideline.get("guideline_url", ""),
            "phenotype": guideline.get("phenotype_name", ""),
            "gene": guideline.get("gene", ""),
            "summary": guideline.get("summary", ""),
            "recommendation": guideline.get("recommendation", "")
        })
    else:
        # Add CPIC main page as fallback
        explanation["guideline_citations"].append({
            "type": "cpic_reference",
            "source": "CPIC Guidelines",
            "url": "https://cpicpgx.org/guidelines/",
            "description": "Clinical Pharmacogenetics Implementation Consortium Guidelines"
        })

    if live_fda_warning:
        explanation["guideline_citations"].append({
            "type": "openfda_label_warning",
            "source": live_fda_warning.get("source", "OpenFDA"),
            "url": live_fda_warning.get("url", ""),
            "warning_excerpt": live_fda_warning.get("warning_excerpt", ""),
        })
    
    return explanation

def get_fallback(drug, phenotype, error_msg, variants=None, guideline=None, live_fda_warning=None):
    """Fallback response when LLM fails"""
    print(f"Using fallback: {error_msg}")

    # Do not leak raw provider errors into user-facing mechanism text.
    if guideline:
        summary = guideline.get("summary") or f"Patient exhibits {phenotype} phenotype for {drug}."
        mechanism = guideline.get("mechanism") or guideline.get(
            "recommendation",
            f"Use CPIC-guided prescribing for {drug} based on phenotype {phenotype}.",
        )
    else:
        summary = f"Patient exhibits {phenotype} phenotype requiring clinical review."
        mechanism = (
            "Mechanism generated from rule-based CPIC fallback pathway. "
            "Refer to CPIC guidance for final prescribing decisions."
        )

    explanation = {
        "summary": summary,
        "mechanism": mechanism,
    }
    
    # Add structured citations even in fallback
    explanation = add_structured_citations(explanation, guideline, variants or [], live_fda_warning)
    
    return explanation

# Optional: Add endpoint to test database connectivity
def test_database():
    """Test if database is accessible"""
    try:
        drug = retriever.get_drug_info("CODEINE")
        if drug:
            print(f"Database connected. Found drug: {drug['name']} ({drug['gene']})")
            return True
    except Exception as e:
        print(f"Database error: {e}")
    return False

# Run test on import
if __name__ != "__main__":
    test_database()
