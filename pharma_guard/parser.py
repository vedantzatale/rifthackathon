"""
Pure Python VCF Parser for PharmaGuard
RIFT 2026 Hackathon - Compliant with 6 genes requirement
"""

import re
from typing import List, Dict, Any

# Complete mapping of all target variants for 6 genes
TARGET_VARIANTS = {
    # CYP2D6 (Codeine, Tamoxifen)
    "rs1065852": {"gene": "CYP2D6", "allele": "*4", "function": "Poor metabolizer", "cpic_level": "A"},
    "rs3892097": {"gene": "CYP2D6", "allele": "*4", "function": "Poor metabolizer", "cpic_level": "A"},
    "rs5030655": {"gene": "CYP2D6", "allele": "*6", "function": "Poor metabolizer", "cpic_level": "A"},
    "rs5030865": {"gene": "CYP2D6", "allele": "*3", "function": "Poor metabolizer", "cpic_level": "A"},
    
    # CYP2C19 (Clopidogrel, Voriconazole)
    "rs4244285": {"gene": "CYP2C19", "allele": "*2", "function": "Loss of function", "cpic_level": "A"},
    "rs4986893": {"gene": "CYP2C19", "allele": "*3", "function": "Loss of function", "cpic_level": "A"},
    "rs12248560": {"gene": "CYP2C19", "allele": "*17", "function": "Gain of function", "cpic_level": "A"},
    
    # CYP2C9 (Warfarin, Phenytoin)
    "rs1799853": {"gene": "CYP2C9", "allele": "*2", "function": "Reduced function", "cpic_level": "A"},
    "rs1057910": {"gene": "CYP2C9", "allele": "*3", "function": "Reduced function", "cpic_level": "A"},
    "rs28371686": {"gene": "CYP2C9", "allele": "*5", "function": "Reduced function", "cpic_level": "A"},
    "rs9332131": {"gene": "CYP2C9", "allele": "*6", "function": "Reduced function", "cpic_level": "A"},
    
    # SLCO1B1 (Simvastatin)
    "rs4149056": {"gene": "SLCO1B1", "allele": "*5", "function": "Reduced function", "cpic_level": "A"},
    "rs2306283": {"gene": "SLCO1B1", "allele": "*1b", "function": "Normal function", "cpic_level": "A"},
    
    # TPMT (Azathioprine, Mercaptopurine)
    "rs1800462": {"gene": "TPMT", "allele": "*2", "function": "Loss of function", "cpic_level": "A"},
    "rs1800460": {"gene": "TPMT", "allele": "*3B", "function": "Loss of function", "cpic_level": "A"},
    "rs1142345": {"gene": "TPMT", "allele": "*3C", "function": "Loss of function", "cpic_level": "A"},
    
    # DPYD (Fluorouracil, Capecitabine)
    "rs3918290": {"gene": "DPYD", "allele": "*2A", "function": "Loss of function", "cpic_level": "A"},
    "rs55886062": {"gene": "DPYD", "allele": "*13", "function": "Loss of function", "cpic_level": "A"},
    "rs67376798": {"gene": "DPYD", "allele": "*9B", "function": "Reduced function", "cpic_level": "A"},
    "rs75017182": {"gene": "DPYD", "allele": "HapB3", "function": "Reduced function", "cpic_level": "A"},
}

# Drug-to-gene mapping
DRUG_GENE_MAP = {
    "CODEINE": ["CYP2D6"],
    "WARFARIN": ["CYP2C9", "VKORC1"],
    "CLOPIDOGREL": ["CYP2C19"],
    "SIMVASTATIN": ["SLCO1B1"],
    "AZATHIOPRINE": ["TPMT"],
    "FLUOROURACIL": ["DPYD"],
    "FLUOXETINE": ["CYP2D6"],
    "PAROXETINE": ["CYP2D6"],
    "RISPERIDONE": ["CYP2D6"],
    "IBUPROFEN": ["CYP2C9"],
    "OMEPRAZOLE": ["CYP2C19"],
}

def parse_vcf_file(filepath: str) -> List[Dict[str, Any]]:
    """
    Parse VCF file and extract pharmacogenomic variants.
    Pure Python implementation - no external dependencies.
    """
    detected_variants = []
    target_variants = TARGET_VARIANTS
    
    try:
        with open(filepath, 'r') as f:
            for line in f:
                # Skip header lines
                if line.startswith('#'):
                    continue
                
                # Parse VCF columns
                cols = line.strip().split('\t')
                if len(cols) < 8:
                    continue
                
                chrom = cols[0]
                pos = cols[1]
                rsid = cols[2]
                ref = cols[3]
                alt = cols[4]
                qual = cols[5]
                filt = cols[6]
                info = cols[7]

                # Parse INFO field as key=value pairs where possible.
                info_map: Dict[str, str] = {}
                if info and info != ".":
                    for token in info.split(";"):
                        if "=" in token:
                            k, v = token.split("=", 1)
                            info_map[k] = v
                        elif token:
                            info_map[token] = "true"

                # Resolve RSID with fallback to INFO tags.
                if rsid in {".", "", "NA"}:
                    rsid = info_map.get("RS", info_map.get("DBSNP", rsid))
                
                # Check if this is a target variant
                variant_info = target_variants.get(rsid)
                if variant_info:
                    
                    # Extract genotype if sample data exists
                    genotype = "./."
                    read_depth = None
                    if len(cols) >= 10:
                        # Standard VCF format: FORMAT + SAMPLE
                        format_keys = cols[8].split(":")
                        sample_vals = cols[9].split(":")
                        if "GT" in format_keys:
                            gt_idx = format_keys.index("GT")
                            if gt_idx < len(sample_vals):
                                genotype = sample_vals[gt_idx]
                        if "DP" in format_keys:
                            dp_idx = format_keys.index("DP")
                            if dp_idx < len(sample_vals):
                                try:
                                    read_depth = int(sample_vals[dp_idx])
                                except (TypeError, ValueError):
                                    read_depth = None
                        elif sample_vals:
                            genotype = sample_vals[0]
                    elif len(cols) == 9:
                        # Some hackathon VCFs provide genotype directly in col 9.
                        c9 = cols[8].strip()
                        if GT_RE.fullmatch(c9):
                            genotype = c9
                        elif "GT" in info_map and GT_RE.fullmatch(info_map["GT"]):
                            genotype = info_map["GT"]
                    elif "GT" in info_map and GT_RE.fullmatch(info_map["GT"]):
                        genotype = info_map["GT"]
                    
                    # Extract additional info from INFO field
                    gene = variant_info["gene"]
                    allele = variant_info["allele"]
                    function = variant_info["function"]
                    allele_source = "lookup"
                    
                    # Try to get gene from INFO if available
                    if 'GENE=' in info:
                        gene_match = GENE_RE.search(info)
                        if gene_match:
                            gene = gene_match.group(1)
                    elif "GENE" in info_map:
                        gene = info_map["GENE"]

                    # Prefer star allele annotation when available.
                    if "STAR" in info_map and info_map["STAR"]:
                        allele = info_map["STAR"]
                        allele_source = "STAR"

                    if read_depth is None and "DP" in info_map:
                        try:
                            read_depth = int(info_map["DP"])
                        except (TypeError, ValueError):
                            read_depth = None
                    
                    detected_variants.append({
                        "rsid": rsid,
                        "gene": gene,
                        "allele": allele,
                        "allele_source": allele_source,
                        "has_star_annotation": allele_source == "STAR",
                        "function": function,
                        "cpic_level": variant_info["cpic_level"],
                        "genotype": genotype,
                        "chromosome": chrom,
                        "position": pos,
                        "ref": ref,
                        "alt": alt,
                        "quality": qual,
                        "read_depth": read_depth,
                        "filter": filt
                    })
        
        return detected_variants
        
    except Exception as e:
        print(f"VCF Parser Error: {e}")
        return []

GENE_RE = re.compile(r'GENE=([^;]+)')
GT_RE = re.compile(r'^[0-9.]+[\/|][0-9.]+$')

HOM_ALT = {"1/1", "1|1"}
HET = {"0/1", "1/0", "0|1", "1|0"}
HOM_REF = {"0/0", "0|0"}

def get_variants_by_gene(variants: List[Dict], gene: str) -> List[Dict]:
    """Filter variants by gene"""
    return [v for v in variants if v["gene"] == gene]

def get_diplotype(variants: List[Dict], gene: str) -> str:
    """
    Determine diplotype for a gene based on variants.
    Fixed version - correctly handles homozygous variants.
    """
    gene_variants = get_variants_by_gene(variants, gene)
    
    if not gene_variants:
        return "*1/*1"  # Default wild type
    
    # Collect non-reference variant alleles only.
    alt_alleles = []
    for v in gene_variants:
        genotype = v.get("genotype")
        if genotype in HOM_ALT:
            alt_alleles.append(v["allele"])
            alt_alleles.append(v["allele"])
        elif genotype in HET:
            alt_alleles.append(v["allele"])

    if not alt_alleles:
        return "*1/*1"
    if len(alt_alleles) == 1:
        return _canonical_diplotype("*1", alt_alleles[0])
    return _canonical_diplotype(alt_alleles[0], alt_alleles[1])

def _canonical_diplotype(a: str, b: str) -> str:
    if a == "*1" and b != "*1":
        return f"*1/{b}"
    if b == "*1" and a != "*1":
        return f"*1/{a}"
    ordered = sorted([a, b])
    return f"{ordered[0]}/{ordered[1]}"

def get_phenotype(gene: str, diplotype: str) -> str:
    """
    Determine phenotype based on gene and diplotype.
    Enhanced version with better pattern matching.
    """
    if "/" in diplotype:
        a, b = diplotype.split("/", 1)
    else:
        a, b = diplotype, diplotype
    pair = {a, b}

    # CYP2D6 phenotype determination
    if gene == "CYP2D6":
        if pair in [{"*4"}, {"*3"}, {"*5"}, {"*6"}]:
            return "PM"
        elif ("*1" in pair and pair.intersection({"*3", "*4", "*5", "*6"})) or pair in [{"*2", "*4"}, {"*4", "*41"}]:
            return "IM"
        elif pair in [{"*1"}, {"*1", "*2"}, {"*2"}]:
            return "NM"
        elif "xN" in a or "xN" in b:
            return "UM"
    
    # CYP2C19 phenotype determination
    elif gene == "CYP2C19":
        if pair in [{"*2"}, {"*3"}, {"*2", "*3"}]:
            return "PM"
        elif "*1" in pair and pair.intersection({"*2", "*3"}):
            return "IM"
        elif pair == {"*1"}:
            return "NM"
        elif "*17" in pair:
            return "RM"
    
    # CYP2C9 phenotype determination
    elif gene == "CYP2C9":
        if pair in [{"*3"}, {"*2", "*3"}]:
            return "PM"
        elif ("*1" in pair and pair.intersection({"*2", "*3"})) or pair == {"*2"}:
            return "IM"
        elif pair == {"*1"}:
            return "NM"
    
    # SLCO1B1 phenotype (different naming)
    elif gene == "SLCO1B1":
        if "*5/*5" in diplotype:
            return "Poor function"
        elif "*1/*5" in diplotype or "*5/*1b" in diplotype:
            return "Intermediate function"
        else:
            return "Normal function"
    
    # TPMT phenotype
    elif gene == "TPMT":
        if "*2/*2" in diplotype or "*3A/*3A" in diplotype or "*3C/*3C" in diplotype:
            return "Poor metabolizer"
        elif "*1/*2" in diplotype or "*1/*3A" in diplotype or "*1/*3C" in diplotype:
            return "Intermediate metabolizer"
        else:
            return "Normal metabolizer"
    
    # DPYD phenotype
    elif gene == "DPYD":
        if "*2A/*2A" in diplotype or "*13/*13" in diplotype:
            return "Poor metabolizer"
        elif "*1/*2A" in diplotype or "*1/*13" in diplotype:
            return "Intermediate metabolizer"
        else:
            return "Normal metabolizer"
    
    return "Unknown"
