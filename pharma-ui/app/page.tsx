"use client";
import { useState, useRef } from 'react';
import jsPDF from 'jspdf';
import 'jspdf-autotable';

type ThemeMode = 'light' | 'dark';

interface RiskAssessment {
  risk_label?: string;
  confidence_score?: number;
  severity?: string;
}

interface DetectedVariant {
  rsid?: string;
  gene?: string;
  allele?: string;
  function?: string;
}

interface PharmacogenomicProfile {
  primary_gene?: string;
  phenotype?: string;
  diplotype?: string;
  activity_score_breakdown?: {
    allele_1?: { allele?: string; activity_value?: number };
    allele_2?: { allele?: string; activity_value?: number };
    total_activity_score?: number;
    derived_phenotype?: string;
    effective_phenotype?: string;
  };
  detected_variants?: DetectedVariant[];
}

interface ClinicalRecommendation {
  action?: string;
  guideline_source?: string;
  ddgi_assessment?: {
    applied?: boolean;
    effective_phenotype?: string;
    interactions?: Array<{
      medication?: string;
      gene?: string;
      effect?: string;
      strength?: string;
      from_phenotype?: string;
      to_phenotype?: string;
    }>;
  };
  metabolic_blockade?: {
    pathway_type?: string;
    status?: string;
    drug_type?: string;
  };
}

interface ComprehensivePanelItem {
  risk_label?: string;
  gene?: string;
}

interface VariantCitation {
  rsid?: string;
  dbSNP_url?: string;
  gene?: string;
  allele?: string;
  function?: string;
}

interface GuidelineCitation {
  source?: string;
  phenotype?: string;
  gene?: string;
  url?: string;
}

interface LlmGeneratedExplanation {
  summary?: string;
  mechanism?: string;
  variant_citations?: VariantCitation[];
  guideline_citations?: GuidelineCitation[];
}

interface AnalyzeResponse {
  patient_id?: string;
  drug?: string;
  timestamp?: string;
  risk_assessment?: RiskAssessment;
  pharmacogenomic_profile?: PharmacogenomicProfile;
  clinical_recommendation?: ClinicalRecommendation;
  llm_generated_explanation?: LlmGeneratedExplanation;
  comprehensive_panel?: Record<string, ComprehensivePanelItem>;
}

interface BatchDrugResult {
  risk_label?: string;
  gene?: string;
  phenotype?: string;
  recommendation?: string;
}

interface PolypharmacyWarning {
  severity?: string;
  gene?: string;
  warning?: string;
  clinical_note?: string;
}

interface BatchAnalyzeResponse {
  patient_id?: string;
  timestamp?: string;
  drugs_analyzed?: string[];
  results?: Record<string, BatchDrugResult>;
  polypharmacy_warnings?: PolypharmacyWarning[];
}

type AutoTableDoc = jsPDF & {
  autoTable: (options: {
    startY?: number;
    head: string[][];
    body: string[][];
    theme?: string;
    headStyles?: { fillColor?: [number, number, number] };
  }) => void;
};

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";
const apiUrl = (path: string) => `${API_BASE_URL}${path}`;

export default function Home() {
  const [file, setFile] = useState<File | null>(null);
  const [drug, setDrug] = useState('CLOPIDOGREL');
  const [drugs, setDrugs] = useState('');
  const [concomitantMeds, setConcomitantMeds] = useState('');
  const [isMultiDrug, setIsMultiDrug] = useState(false);
  const [result, setResult] = useState<AnalyzeResponse | null>(null);
  const [batchResult, setBatchResult] = useState<BatchAnalyzeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [activeDemo, setActiveDemo] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof window === 'undefined') return 'light';
    return (localStorage.getItem('pharmaguard-theme') as ThemeMode) || 'light';
  });
  const [showPrivacyToast, setShowPrivacyToast] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Toggle theme and save to localStorage
  const toggleTheme = () => {
    const newTheme = theme === 'light' ? 'dark' : 'light';
    setTheme(newTheme);
    localStorage.setItem('pharmaguard-theme', newTheme);
  };

  // Drag and drop handlers
  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    
    const droppedFile = e.dataTransfer.files[0];
    if (droppedFile && droppedFile.name.endsWith('.vcf')) {
      if (droppedFile.size > 5 * 1024 * 1024) {
        alert('File size exceeds 5MB limit');
        return;
      }
      setFile(droppedFile);
      simulateUploadProgress();
    } else {
      alert('Please drop a valid .vcf file');
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      if (selectedFile.size > 5 * 1024 * 1024) {
        alert('File size exceeds 5MB limit');
        return;
      }
      setFile(selectedFile);
      simulateUploadProgress();
    }
  };

  const simulateUploadProgress = () => {
    setUploadProgress(0);
    const interval = setInterval(() => {
      setUploadProgress(prev => {
        if (prev >= 100) {
          clearInterval(interval);
          return 100;
        }
        return prev + 10;
      });
    }, 100);
  };

  const downloadSampleVCF = (type: string) => {
    const sampleFiles = {
      normal: 'normal_metabolizer.vcf',
      intermediate: 'intermediate_metabolizer.vcf',
      poor: 'poor_metabolizer.vcf',
      rapid: 'rapid_metabolizer.vcf'
    };
    
    const filename = sampleFiles[type as keyof typeof sampleFiles];
    const link = document.createElement('a');
    link.href = `/sample_vcfs/${filename}`;
    link.download = filename;
    link.click();
  };

  const buildInlineDemoVcf = (type: string): { filename: string; content: string } => {
    const templates: Record<string, { filename: string; variants: string[] }> = {
      normal: {
        filename: "normal_metabolizer.vcf",
        variants: [
          "10\t94761900\trs4244285\tG\tA\t99\tPASS\tGENE=CYP2C19;STAR=*2\tGT:DP\t0/0:96",
          "22\t42128945\trs3892097\tC\tT\t99\tPASS\tGENE=CYP2D6;STAR=*4\tGT:DP\t0/0:88",
        ],
      },
      intermediate: {
        filename: "intermediate_metabolizer.vcf",
        variants: [
          "10\t96702035\trs1799853\tC\tT\t98\tPASS\tGENE=CYP2C9;STAR=*2\tGT:DP\t0/1:104",
          "10\t96741053\trs1057910\tA\tC\t98\tPASS\tGENE=CYP2C9;STAR=*3\tGT:DP\t0/0:101",
        ],
      },
      poor: {
        filename: "poor_metabolizer.vcf",
        variants: [
          "22\t42128945\trs3892097\tC\tT\t99\tPASS\tGENE=CYP2D6;STAR=*4\tGT:DP\t1/1:112",
          "22\t42130692\trs5030655\tA\tDEL\t96\tPASS\tGENE=CYP2D6;STAR=*6\tGT:DP\t0/1:97",
        ],
      },
      rapid: {
        filename: "rapid_metabolizer.vcf",
        variants: [
          "10\t94781859\trs12248560\tC\tT\t99\tPASS\tGENE=CYP2C19;STAR=*17\tGT:DP\t1/1:120",
          "10\t94761900\trs4244285\tG\tA\t99\tPASS\tGENE=CYP2C19;STAR=*2\tGT:DP\t0/0:110",
        ],
      },
    };

    const selected = templates[type] || templates.normal;
    const header = [
      "##fileformat=VCFv4.2",
      "##source=PharmaGuardInlineDemo",
      "##INFO=<ID=GENE,Number=1,Type=String,Description=\"Gene symbol\">",
      "##INFO=<ID=STAR,Number=1,Type=String,Description=\"Star allele annotation\">",
      "##FORMAT=<ID=GT,Number=1,Type=String,Description=\"Genotype\">",
      "##FORMAT=<ID=DP,Number=1,Type=Integer,Description=\"Read depth\">",
      "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tSAMPLE",
    ];

    return {
      filename: selected.filename,
      content: `${header.join("\n")}\n${selected.variants.join("\n")}\n`,
    };
  };

  const loadDemoPatient = async (type: string) => {
    setLoading(true);
    setResult(null);
    setBatchResult(null);
    setActiveDemo(type);
    setUploadProgress(0);
    
    const demos: Record<string, { drug: string; file: string; label: string }> = {
      normal: { 
        drug: 'CLOPIDOGREL', 
        file: 'normal_metabolizer.vcf',
        label: 'Normal Metabolizer'
      },
      intermediate: { 
        drug: 'WARFARIN', 
        file: 'intermediate_metabolizer.vcf',
        label: 'Intermediate Risk'
      },
      poor: { 
        drug: 'CODEINE', 
        file: 'poor_metabolizer.vcf',
        label: 'Poor Metabolizer'
      },
      rapid: { 
        drug: 'CODEINE', 
        file: 'rapid_metabolizer.vcf',
        label: 'Rapid Metabolizer'
      }
    };
    
    const demo = demos[type];
    if (!demo) return;
    
    setDrug(demo.drug);
    setDrugs('');
    setConcomitantMeds('');
    setIsMultiDrug(false);
    
    try {
      let file: File;
      const response = await fetch(`/sample_vcfs/${demo.file}`);
      if (response.ok) {
        const blob = await response.blob();
        file = new File([blob], demo.file, { type: 'text/plain' });
      } else {
        const inlineDemo = buildInlineDemoVcf(type);
        file = new File([inlineDemo.content], inlineDemo.filename, { type: 'text/plain' });
      }

      setFile(file);
      simulateUploadProgress();
      
      const formData = new FormData();
      formData.append('vcf', file);
      formData.append('drug', demo.drug);
      
      const apiRes = await fetch(apiUrl('/analyze'), {
        method: 'POST',
        body: formData,
      });
      const data = await apiRes.json();
      setResult(data);
      setShowPrivacyToast(true);
      setTimeout(() => setShowPrivacyToast(false), 5000);
    } catch (error) {
      console.error("Demo failed:", error);
      alert("Demo patient unavailable. Please upload your own VCF file.");
    }
    setLoading(false);
  };

  const handleAnalyze = async () => {
    if (!file) return alert("Please upload a VCF file");
    setLoading(true);
    setResult(null);
    setBatchResult(null);
    setActiveDemo(null);
    setUploadProgress(0);
    
    const formData = new FormData();
    formData.append('vcf', file);
    
    try {
      let apiRes;
      if (isMultiDrug) {
        const drugList = drugs.split(',').map(d => d.trim()).filter(d => d);
        if (drugList.length === 0) {
          alert("Please enter at least one drug");
          setLoading(false);
          return;
        }
        formData.append('drugs', drugList.join(','));
        apiRes = await fetch(apiUrl('/analyze/batch'), {
          method: 'POST',
          body: formData,
        });
        const data = await apiRes.json();
        setBatchResult(data);
      } else {
        formData.append('drug', drug);
        if (concomitantMeds.trim()) {
          formData.append('concomitant_medications', concomitantMeds.toUpperCase());
        }
        apiRes = await fetch(apiUrl('/analyze'), {
          method: 'POST',
          body: formData,
        });
        const data = await apiRes.json();
        setResult(data);
      }
      
      setUploadProgress(100);
      setShowPrivacyToast(true);
      setTimeout(() => setShowPrivacyToast(false), 5000);
      
    } catch (error) {
      console.error("Connection failed:", error);
      alert("Failed to connect to backend. Is your FastAPI server running?");
    }
    setLoading(false);
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    alert('Copied to clipboard!');
  };

  const downloadJSON = (data: unknown, filename: string) => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const generatePDF = () => {
    if (!result && !batchResult) return;
    
    const data = result || batchResult;
    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.getWidth();
    
    // Header
    doc.setFillColor(0, 102, 204);
    doc.rect(0, 0, pageWidth, 20, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(12);
    doc.text('PharmaGuard Clinical Report', 14, 13);
    
    // Reset color
    doc.setTextColor(0, 0, 0);
    
    // Patient Info
    doc.setFontSize(10);
    doc.text(`Patient ID: ${data.patient_id || 'N/A'}`, 14, 30);
    doc.text(`Date: ${new Date(data.timestamp || Date.now()).toLocaleString()}`, 14, 36);
    
    let yPos = 45;
    
    if (batchResult) {
      // Multiple drugs report
      doc.setFontSize(12);
      doc.setTextColor(0, 102, 204);
      doc.text('Polypharmacy Analysis', 14, yPos);
      yPos += 10;
      
      doc.setTextColor(0, 0, 0);
      doc.setFontSize(10);
      doc.text(`Drugs Analyzed: ${batchResult.drugs_analyzed?.join(', ')}`, 14, yPos);
      yPos += 10;
      
      // Bottleneck Warnings
      if (batchResult.polypharmacy_warnings?.length > 0) {
        doc.setFontSize(12);
        doc.setTextColor(0, 102, 204);
        doc.text('Metabolic Bottleneck Warnings', 14, yPos);
        yPos += 10;
        
        doc.setTextColor(0, 0, 0);
        doc.setFontSize(10);
        batchResult.polypharmacy_warnings.forEach((warning: PolypharmacyWarning) => {
          doc.setTextColor(255, 0, 0);
          doc.text(`⚠️ ${warning.warning}`, 20, yPos);
          yPos += 6;
          doc.setTextColor(0, 0, 0);
          doc.text(`   ${warning.clinical_note}`, 20, yPos);
          yPos += 10;
        });
      }
      
      // Results table
      const tableData = Object.entries(batchResult.results || {}).map(([drugName, data]) => [
        drugName,
        data.risk_label || 'Unknown',
        data.gene || 'Unknown',
        data.phenotype || 'Unknown'
      ]);
      
      (doc as AutoTableDoc).autoTable({
        startY: yPos,
        head: [['Drug', 'Risk', 'Gene', 'Phenotype']],
        body: tableData,
        theme: 'striped',
        headStyles: { fillColor: [0, 102, 204] },
      });
      
    } else if (result) {
      // Single drug report
      doc.text(`Drug: ${result.drug || 'N/A'}`, 14, yPos);
      yPos += 10;
      
      // Risk Assessment
      doc.setFontSize(12);
      doc.setTextColor(0, 102, 204);
      doc.text('Risk Assessment', 14, yPos);
      yPos += 8;
      
      doc.setTextColor(0, 0, 0);
      doc.setFontSize(10);
      doc.text(`Risk Level: ${result.risk_assessment?.risk_label || 'Unknown'}`, 20, yPos);
      yPos += 6;
      doc.text(`Severity: ${result.risk_assessment?.severity || 'Unknown'}`, 20, yPos);
      yPos += 6;
      doc.text(`Confidence: ${((result.risk_assessment?.confidence_score || 0) * 100).toFixed(0)}%`, 20, yPos);
      yPos += 10;
      
      // Gene Info
      doc.setFontSize(12);
      doc.setTextColor(0, 102, 204);
      doc.text('Pharmacogenomic Profile', 14, yPos);
      yPos += 8;
      
      doc.setTextColor(0, 0, 0);
      doc.setFontSize(10);
      doc.text(`Primary Gene: ${result.pharmacogenomic_profile?.primary_gene || 'Unknown'}`, 20, yPos);
      yPos += 6;
      doc.text(`Phenotype: ${result.pharmacogenomic_profile?.phenotype || 'Unknown'}`, 20, yPos);
      yPos += 6;
      doc.text(`Diplotype: ${result.pharmacogenomic_profile?.diplotype || 'Unknown'}`, 20, yPos);
      yPos += 10;
      
      // Clinical Recommendation
      doc.setFontSize(12);
      doc.setTextColor(0, 102, 204);
      doc.text('Clinical Recommendation', 14, yPos);
      yPos += 8;
      
      doc.setTextColor(0, 0, 0);
      doc.setFontSize(10);
      const recommendationLines = doc.splitTextToSize(
        result.clinical_recommendation?.action || 'No recommendation available',
        pageWidth - 40
      );
      doc.text(recommendationLines, 20, yPos);
    }
    
    // Footer
    const pageCount = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i);
      doc.setFontSize(8);
      doc.setTextColor(150, 150, 150);
      doc.text(
        `Generated by PharmaGuard • CPIC Guidelines • Zero-Retention Architecture • ${new Date().toLocaleDateString()}`,
        14,
        doc.internal.pageSize.getHeight() - 10
      );
    }
    
    doc.save(`PharmaGuard_Report_${new Date().toISOString().slice(0,10)}.pdf`);
  };

  const getRiskBadge = (risk: string) => {
    switch(risk) {
      case 'Safe':
        return { 
          bg: theme === 'light' ? 'bg-emerald-100' : 'bg-emerald-900/30',
          text: theme === 'light' ? 'text-emerald-800' : 'text-emerald-300',
          icon: '✓',
          label: 'Safe'
        };
      case 'Adjust Dosage':
        return { 
          bg: theme === 'light' ? 'bg-amber-100' : 'bg-amber-900/30',
          text: theme === 'light' ? 'text-amber-800' : 'text-amber-300',
          icon: '⚠️',
          label: 'Adjust Dosage'
        };
      case 'Toxic':
        return { 
          bg: theme === 'light' ? 'bg-red-100' : 'bg-red-900/30',
          text: theme === 'light' ? 'text-red-800' : 'text-red-300',
          icon: '⛔',
          label: 'Toxic'
        };
      case 'Ineffective':
        return { 
          bg: theme === 'light' ? 'bg-orange-100' : 'bg-orange-900/30',
          text: theme === 'light' ? 'text-orange-800' : 'text-orange-300',
          icon: '✗',
          label: 'Ineffective'
        };
      default:
        return { 
          bg: theme === 'light' ? 'bg-gray-100' : 'bg-gray-800',
          text: theme === 'light' ? 'text-gray-800' : 'text-gray-300',
          icon: '?',
          label: 'Unknown'
        };
    }
  };

  // Format file size
  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  };

  // Theme-based classes
  const themeClasses = {
    light: {
      bg: 'bg-gradient-to-br from-sky-50 via-white to-blue-100',
      card: 'bg-white/90 shadow-[0_12px_34px_rgba(2,132,199,0.10)] backdrop-blur-sm',
      border: 'border-sky-100',
      text: 'text-slate-900',
      textSecondary: 'text-slate-600',
      textMuted: 'text-slate-500',
      headerBg: 'bg-white/80 backdrop-blur-xl',
      headerBorder: 'border-sky-200/80',
      inputBg: 'bg-white',
      inputBorder: 'border-sky-200',
      buttonPrimary: 'bg-sky-600 hover:bg-sky-700 text-white shadow-[0_8px_20px_rgba(2,132,199,0.28)]',
      buttonSecondary: 'bg-sky-50 hover:bg-sky-100 text-slate-700 border border-sky-200',
      accent: 'text-sky-700',
      accentBg: 'bg-sky-100',
      codeBg: 'bg-sky-50/70',
      codeText: 'text-sky-900',
      jsonBg: 'bg-sky-50/70',
      dragActive: 'border-sky-500 bg-sky-100/70',
    },
    dark: {
      bg: 'bg-[#121212]',
      card: 'bg-[#1A1A1A]',
      border: 'border-[#2A2A2A]',
      text: 'text-[#E4E4E7]',
      textSecondary: 'text-[#A0A0A0]',
      textMuted: 'text-[#6B6B6B]',
      headerBg: 'bg-[#1A1A1A]',
      headerBorder: 'border-[#2A2A2A]',
      inputBg: 'bg-[#25252D]',
      inputBorder: 'border-[#3A3A3A]',
      buttonPrimary: 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white',
      buttonSecondary: 'bg-[#25252D] hover:bg-[#2A2A2A] text-[#E4E4E7]',
      accent: 'text-[#93C5FD]',
      accentBg: 'bg-[#1E3A8A]/20',
      codeBg: 'bg-[#25252D]',
      codeText: 'text-[#93C5FD]',
      jsonBg: 'bg-[#1A1A1A]',
      dragActive: 'border-blue-500 bg-blue-900/20',
    }
  };

  const current = themeClasses[theme];

  // Drug options for multi-select
  const drugOptions = [
    { value: 'CODEINE', label: 'Codeine (CYP2D6) - Pain Management', gene: 'CYP2D6' },
    { value: 'FLUOXETINE', label: 'Fluoxetine (CYP2D6) - Antidepressant', gene: 'CYP2D6' },
    { value: 'PAROXETINE', label: 'Paroxetine (CYP2D6) - Antidepressant', gene: 'CYP2D6' },
    { value: 'RISPERIDONE', label: 'Risperidone (CYP2D6) - Antipsychotic', gene: 'CYP2D6' },
    { value: 'WARFARIN', label: 'Warfarin (CYP2C9) - Anticoagulant', gene: 'CYP2C9' },
    { value: 'IBUPROFEN', label: 'Ibuprofen (CYP2C9) - NSAID', gene: 'CYP2C9' },
    { value: 'CLOPIDOGREL', label: 'Clopidogrel (CYP2C19) - Antiplatelet', gene: 'CYP2C19' },
    { value: 'OMEPRAZOLE', label: 'Omeprazole (CYP2C19) - PPI', gene: 'CYP2C19' },
    { value: 'SIMVASTATIN', label: 'Simvastatin (SLCO1B1) - Cholesterol', gene: 'SLCO1B1' },
    { value: 'AZATHIOPRINE', label: 'Azathioprine (TPMT) - Immunosuppressant', gene: 'TPMT' },
    { value: 'FLUOROURACIL', label: 'Fluorouracil (DPYD) - Chemotherapy', gene: 'DPYD' },
  ];

  const heroStats = [
    { label: 'Genes Covered', value: '6+' },
    { label: 'Clinical Rules', value: 'CPIC' },
    { label: 'Data Policy', value: 'Zero-Retention' },
  ];

  return (
    <div className={`relative min-h-screen overflow-x-hidden ${current.bg} ${current.text} font-sans antialiased transition-colors duration-200`}>
      {theme === 'light' && (
        <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
          <div className="absolute -top-24 -left-20 h-80 w-80 rounded-full bg-sky-200/35 blur-3xl" />
          <div className="absolute top-1/3 -right-24 h-96 w-96 rounded-full bg-blue-200/30 blur-3xl" />
          <div className="absolute bottom-[-7rem] left-1/3 h-80 w-80 rounded-full bg-cyan-100/40 blur-3xl" />
        </div>
      )}
      {/* Header */}
      <header className={`border-b ${current.headerBorder} ${current.headerBg} sticky top-0 z-50`}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-gradient-to-br from-sky-500 to-blue-700 rounded flex items-center justify-center flex-shrink-0 shadow-md">
              <span className="text-sm font-semibold text-white">PG</span>
            </div>
            <div>
              <h1 className="text-xl font-semibold">PharmaGuard</h1>
              <p className={`text-xs ${current.textSecondary} hidden sm:block`}>Clinical Pharmacogenomics System</p>
            </div>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
            {/* Privacy Badge */}
            <div className="flex items-center gap-1 px-2 sm:px-3 py-1 bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300 rounded-full text-xs font-medium">
              <span className="text-lg">🔒</span>
              <span className="hidden sm:inline">Zero-Retention</span>
            </div>
            {/* Theme Toggle */}
            <button
              onClick={toggleTheme}
              className={`p-2 rounded-lg ${current.buttonSecondary} transition-colors`}
              aria-label="Toggle theme"
            >
              {theme === 'light' ? '🌙' : '☀️'}
            </button>
            <span className={`px-2 py-1 rounded text-xs ${current.buttonSecondary}`}>v2.0</span>
            <span className={`px-2 py-1 rounded text-xs ${current.accentBg} ${current.accent}`}>CPIC</span>
          </div>
        </div>
      </header>

      <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-6 sm:pt-8">
        <div className="rounded-2xl border border-sky-200/70 bg-white/70 backdrop-blur-xl shadow-[0_18px_60px_rgba(14,116,144,0.16)] p-5 sm:p-7">
          <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-5">
            <div>
              <p className="text-[11px] uppercase tracking-[0.24em] text-sky-700 font-semibold mb-2">Precision Pharmacogenomics</p>
              <h2 className="text-2xl sm:text-3xl font-semibold text-slate-900 leading-tight">
                Clinical-grade PGx analysis with a modern blue-white command center
              </h2>
              <p className={`text-sm ${current.textSecondary} mt-2 max-w-2xl`}>
                Upload a VCF, evaluate drug response risk, and generate structured outputs designed for strict schema validation workflows.
              </p>
            </div>
            <div className="w-full lg:w-auto grid grid-cols-3 gap-2 sm:gap-3">
              {heroStats.map((stat) => (
                <div key={stat.label} className="rounded-xl border border-sky-200 bg-gradient-to-b from-white to-sky-50 px-3 py-3 text-center min-w-[102px]">
                  <p className="text-[10px] uppercase tracking-wider text-sky-700 font-semibold">{stat.label}</p>
                  <p className="text-sm sm:text-base font-semibold text-slate-900 mt-1">{stat.value}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8">
          {/* Left Panel - Input Section */}
          <div className="lg:col-span-4 space-y-6 animate-fade-in">
            {/* Patient Data Card */}
            <div className={`${current.card} rounded-2xl border ${current.border} p-4 sm:p-6 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_42px_rgba(14,116,144,0.18)]`}>
              <h2 className={`text-sm font-medium ${current.textMuted} uppercase tracking-wider mb-4`}>Patient Data</h2>
              
              {/* Demo Patient Tags */}
              <div className="mb-6">
                <p className={`text-xs ${current.textMuted} mb-3`}>Demo Patients</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2">
                  {[
                    { type: 'normal', label: 'Normal' },
                    { type: 'intermediate', label: 'Intermediate' },
                    { type: 'poor', label: 'Poor' },
                    { type: 'rapid', label: 'Rapid' }
                  ].map((demo) => (
                    <button
                      key={demo.type}
                      onClick={() => loadDemoPatient(demo.type)}
                      className={`px-2 py-1.5 rounded-lg text-xs font-medium transition-all ${
                        activeDemo === demo.type 
                          ? 'bg-gradient-to-r from-sky-600 to-blue-700 text-white shadow-md' 
                          : current.buttonSecondary
                      }`}
                    >
                      {demo.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-5">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className={`text-xs ${current.textMuted}`}>
                      {isMultiDrug ? 'Target Medications' : 'Target Medication'}
                    </label>
                    <button
                      onClick={() => {
                        setIsMultiDrug(!isMultiDrug);
                        setResult(null);
                        setBatchResult(null);
                        setDrugs('');
                      }}
                      className={`text-xs px-2 py-1 rounded ${current.buttonSecondary} transition-colors`}
                    >
                      {isMultiDrug ? 'Single' : 'Multi'}
                    </button>
                  </div>
                  
                  {isMultiDrug ? (
                    <div className="space-y-4">
                      {/* Multi-select dropdown */}
                      <div>
                        <select
                          multiple
                          size={4}
                          className={`w-full ${current.inputBg} border ${current.inputBorder} px-3 py-2 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all`}
                          onChange={(e) => {
                            const selectedValues = Array.from(e.target.selectedOptions).map(opt => opt.value);
                            setDrugs(selectedValues.join(', '));
                          }}
                          value={drugs.split(',').map(d => d.trim()).filter(d => d)}
                        >
                          {drugOptions.map((option) => (
                            <option key={option.value} value={option.value} className="py-1 text-sm">
                              {option.label}
                            </option>
                          ))}
                        </select>
                        <p className={`text-xs ${current.textMuted} mt-1`}>
                          Hold Ctrl/Cmd to select multiple
                        </p>
                      </div>

                      {/* OR divider */}
                      <div className="relative">
                        <div className="absolute inset-0 flex items-center">
                          <div className={`w-full border-t ${current.border}`}></div>
                        </div>
                        <div className="relative flex justify-center text-xs">
                          <span className={`px-2 ${current.card} ${current.textMuted}`}>OR</span>
                        </div>
                      </div>

                      {/* Text input */}
                      <div>
                        <input
                          type="text"
                          placeholder="CODEINE, FLUOXETINE..."
                          value={drugs}
                          onChange={(e) => setDrugs(e.target.value.toUpperCase())}
                          className={`w-full ${current.inputBg} border ${current.inputBorder} px-4 py-2.5 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all`}
                        />
                      </div>

                      {/* Selected drugs chips */}
                      {drugs && drugs.split(',').filter(d => d.trim()).length > 0 && (
                        <div className="flex flex-wrap gap-2 mt-2">
                          {drugs.split(',').map((d, i) => d.trim() && (
                            <span
                              key={i}
                              className="bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-300 px-2 py-1 rounded-full text-xs flex items-center gap-1"
                            >
                              {d.trim().length > 8 ? d.trim().substring(0, 8) + '…' : d.trim()}
                              <button
                                onClick={() => {
                                  const newDrugs = drugs.split(',').filter((_, idx) => idx !== i).join(', ');
                                  setDrugs(newDrugs);
                                }}
                                className="hover:text-red-500 font-bold"
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <select 
                      className={`w-full ${current.inputBg} border ${current.inputBorder} px-4 py-2.5 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all appearance-none cursor-pointer`}
                      onChange={(e) => setDrug(e.target.value)}
                      value={drug}
                    >
                      <option value="CLOPIDOGREL">Clopidogrel - Antiplatelet</option>
                      <option value="SIMVASTATIN">Simvastatin - Cholesterol</option>
                      <option value="CODEINE">Codeine - Pain</option>
                      <option value="WARFARIN">Warfarin - Anticoagulant</option>
                      <option value="AZATHIOPRINE">Azathioprine - Immunosuppressant</option>
                      <option value="FLUOROURACIL">Fluorouracil - Chemotherapy</option>
                      <option value="FLUOXETINE">Fluoxetine - Antidepressant</option>
                    </select>
                  )}
                </div>

                {!isMultiDrug && (
                  <div>
                    <label className={`block text-xs ${current.textMuted} mb-2`}>
                      Concomitant Medications (DDGI)
                    </label>
                    <input
                      type="text"
                      placeholder="OMEPRAZOLE, FLUOXETINE, RIFAMPIN"
                      value={concomitantMeds}
                      onChange={(e) => setConcomitantMeds(e.target.value.toUpperCase())}
                      className={`w-full ${current.inputBg} border ${current.inputBorder} px-4 py-2.5 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all`}
                    />
                    <p className={`text-xs ${current.textMuted} mt-1`}>
                      Used for Drug-Drug-Gene Interaction phenoconversion.
                    </p>
                  </div>
                )}

                {/* Drag & Drop File Upload */}
                <div>
                  <label className={`block text-xs ${current.textMuted} mb-2`}>Genomic File (.vcf) • Max 5MB</label>
                  <div
                    className={`relative border-2 border-dashed rounded-xl p-4 sm:p-6 transition-all ${
                      isDragging 
                        ? current.dragActive
                        : `${current.inputBorder} ${current.inputBg}`
                    }`}
                    onDragEnter={handleDragEnter}
                    onDragLeave={handleDragLeave}
                    onDragOver={handleDragOver}
                    onDrop={handleDrop}
                  >
                    <input
                      type="file"
                      ref={fileInputRef}
                      accept=".vcf"
                      onChange={handleFileSelect}
                      className="hidden"
                      id="file-upload"
                    />
                    
                    <div className="text-center">
                      <div className="text-3xl mb-2">📁</div>
                      {file ? (
                        <div className="space-y-2">
                          <p className="text-sm font-medium truncate max-w-[200px] mx-auto">
                            {file.name}
                          </p>
                          <p className={`text-xs ${current.textMuted}`}>
                            {formatFileSize(file.size)} • {(file.size / (5 * 1024 * 1024) * 100).toFixed(0)}% of 5MB
                          </p>
                          {/* File size warning */}
                          {file.size > 4.5 * 1024 * 1024 && (
                            <p className="text-xs text-amber-600 dark:text-amber-400">
                              ⚠️ Close to size limit
                            </p>
                          )}
                          <button
                            onClick={() => {
                              setFile(null);
                              if (fileInputRef.current) fileInputRef.current.value = '';
                            }}
                            className={`text-xs ${current.buttonSecondary} px-2 py-1 rounded mt-2`}
                          >
                            Remove
                          </button>
                        </div>
                      ) : (
                        <>
                          <p className="text-sm mb-1">
                            <span className="font-medium text-blue-600 dark:text-blue-400">Click to upload</span> or drag and drop
                          </p>
                          <p className={`text-xs ${current.textMuted}`}>
                            VCF files only (max 5MB)
                          </p>
                        </>
                      )}
                      
                      {/* Hidden file input trigger */}
                      {!file && (
                        <button
                          onClick={() => fileInputRef.current?.click()}
                          className={`mt-3 text-xs ${current.buttonSecondary} px-3 py-1.5 rounded-lg`}
                        >
                          Select File
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Upload Progress Bar */}
                  {uploadProgress > 0 && uploadProgress < 100 && (
                    <div className="mt-3">
                      <div className="flex justify-between text-xs mb-1">
                        <span className={current.textMuted}>Uploading...</span>
                        <span className={current.textMuted}>{uploadProgress}%</span>
                      </div>
                      <div className={`w-full h-2 ${current.inputBg} rounded-full overflow-hidden`}>
                        <div
                          className="h-full bg-blue-600 transition-all duration-300"
                          style={{ width: `${uploadProgress}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Sample VCF Downloads */}
                <div className="mt-4">
                  <p className={`text-xs ${current.textMuted} mb-2`}>Sample VCF Files</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => downloadSampleVCF('normal')}
                      className={`text-xs ${current.buttonSecondary} px-2 py-1.5 rounded-lg flex items-center justify-center gap-1`}
                    >
                      <span>⬇️</span> Normal
                    </button>
                    <button
                      onClick={() => downloadSampleVCF('intermediate')}
                      className={`text-xs ${current.buttonSecondary} px-2 py-1.5 rounded-lg flex items-center justify-center gap-1`}
                    >
                      <span>⬇️</span> Intermediate
                    </button>
                    <button
                      onClick={() => downloadSampleVCF('poor')}
                      className={`text-xs ${current.buttonSecondary} px-2 py-1.5 rounded-lg flex items-center justify-center gap-1`}
                    >
                      <span>⬇️</span> Poor
                    </button>
                    <button
                      onClick={() => downloadSampleVCF('rapid')}
                      className={`text-xs ${current.buttonSecondary} px-2 py-1.5 rounded-lg flex items-center justify-center gap-1`}
                    >
                      <span>⬇️</span> Rapid
                    </button>
                  </div>
                </div>

                <button 
                  onClick={handleAnalyze}
                  disabled={loading || !file}
                  className={`w-full ${current.buttonPrimary} py-3 rounded-xl font-semibold tracking-wide transition-all duration-300 disabled:opacity-50 flex items-center justify-center gap-2 mt-4 hover:-translate-y-0.5`}
                >
                  {loading ? (
                    <>
                      <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                      </svg>
                      <span>Analyzing...</span>
                    </>
                  ) : (
                    <span>Run Analysis</span>
                  )}
                </button>
              </div>
            </div>

            {/* Drug List - Badges */}
            <div className={`${current.card} rounded-2xl border ${current.border} p-4 sm:p-6 hidden sm:block transition-all duration-300 hover:-translate-y-0.5 hover:shadow-[0_18px_42px_rgba(14,116,144,0.16)]`}>
              <h3 className={`text-xs font-medium ${current.textMuted} uppercase tracking-wider mb-4`}>Supported Drugs & Genes</h3>
              <div className="grid grid-cols-2 gap-2">
                {[
                  'CYP2D6 • Codeine',
                  'CYP2C9 • Warfarin',
                  'CYP2C19 • Clopidogrel',
                  'SLCO1B1 • Simvastatin',
                  'TPMT • Azathioprine',
                  'DPYD • Fluorouracil'
                ].map((item, i) => (
                  <div key={i} className={`${current.inputBg} px-3 py-2 rounded-lg text-xs ${current.textMuted}`}>
                    {item}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right Panel - Results Section */}
          <div className="lg:col-span-8 space-y-6 animate-fade-in animation-delay-120">
            {!result && !batchResult ? (
              <div className={`${current.card} rounded-2xl border ${current.border} p-8 sm:p-12 flex items-center justify-center min-h-[400px]`}>
                <div className="text-center">
                  <div className={`text-6xl mb-4 ${current.textMuted}`}>🧬</div>
                  <h3 className={`text-lg font-medium ${current.textSecondary} mb-2`}>Ready to Analyze</h3>
                  <p className={`text-sm ${current.textMuted} max-w-xs mx-auto`}>
                    Upload a VCF file or select a demo patient to begin pharmacogenomic analysis
                  </p>
                </div>
              </div>
            ) : batchResult ? (
              <div className="space-y-6">
                {/* Polypharmacy Warnings */}
                {batchResult.polypharmacy_warnings?.length > 0 && (
                  <div className="space-y-3">
                    <h3 className={`text-lg font-semibold ${current.text} px-1`}>Metabolic Bottleneck Analysis</h3>
                    {batchResult.polypharmacy_warnings.map((warning: PolypharmacyWarning, idx: number) => (
                      <div
                        key={idx}
                        className={`p-4 sm:p-5 rounded-2xl flex flex-col sm:flex-row items-start gap-4 shadow-sm ${
                          warning.severity === 'critical' 
                            ? 'bg-red-100 dark:bg-red-950/30 border-l-4 border-red-600'
                            : warning.severity === 'high'
                            ? 'bg-orange-100 dark:bg-orange-950/30 border-l-4 border-orange-600'
                            : 'bg-amber-100 dark:bg-amber-950/30 border-l-4 border-amber-600'
                        }`}
                      >
                        <span className="text-3xl">
                          {warning.severity === 'critical' ? '🚨' : '⚠️'}
                        </span>
                        <div className="flex-1">
                          <div className="flex flex-wrap items-center gap-3 mb-2">
                            <h4 className="font-bold text-base">
                              {warning.gene} Metabolic Bottleneck
                            </h4>
                            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                              warning.severity === 'critical'
                                ? 'bg-red-600 text-white'
                                : warning.severity === 'high'
                                ? 'bg-orange-600 text-white'
                                : 'bg-amber-600 text-white'
                            }`}>
                              {warning.severity.toUpperCase()} RISK
                            </span>
                          </div>
                          <p className="text-sm mb-2">{warning.warning}</p>
                          <p className="text-sm opacity-80 bg-black/5 dark:bg-white/5 p-3 rounded-lg">
                            {warning.clinical_note}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Multiple Drugs Results */}
                <div>
                  <h3 className={`text-lg font-semibold ${current.text} mb-4 px-1`}>
                    Analysis Results ({batchResult.drugs_analyzed?.length} drugs)
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {Object.entries(batchResult.results || {}).map(([drugName, data]) => {
                      const badge = getRiskBadge(data.risk_label);
                      return (
                        <div key={drugName} className={`${current.card} p-4 sm:p-5 rounded-2xl border ${current.border} hover:shadow-[0_16px_34px_rgba(14,116,144,0.16)] transition-all duration-300`}>
                          <div className="flex justify-between items-start mb-3">
                            <h4 className="font-bold text-base">{drugName}</h4>
                            <span className={`px-2.5 py-1 rounded-md text-xs font-medium ${badge.bg} ${badge.text}`}>
                              {badge.icon} {data.risk_label}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-3 text-sm mb-3">
                            <div>
                              <span className={`${current.textMuted} text-xs`}>Gene</span>
                              <p className="font-mono font-medium">{data.gene}</p>
                            </div>
                            <div>
                              <span className={`${current.textMuted} text-xs`}>Phenotype</span>
                              <p className="font-medium">{data.phenotype}</p>
                            </div>
                          </div>
                          <p className={`text-sm ${current.textSecondary} line-clamp-2`}>
                            {data.recommendation}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Batch JSON Output */}
                <div className={`${current.card} rounded-2xl border ${current.border} overflow-hidden`}>
                  <div className={`${current.inputBg} px-4 sm:px-5 py-3 border-b ${current.border} flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3`}>
                    <div className="flex items-center gap-3">
                      <span className={`text-xs font-mono ${current.textMuted}`}>JSON Output</span>
                      <span className="text-xs bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300 px-2 py-0.5 rounded-full">
                        Zero-Retention
                      </span>
                    </div>
                    <div className="flex gap-2 w-full sm:w-auto">
                      <button
                        onClick={() => generatePDF()}
                        className={`text-xs ${current.buttonSecondary} px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1 flex-1 sm:flex-initial justify-center`}
                      >
                        <span>📄</span> PDF
                      </button>
                      <button
                        onClick={() => copyToClipboard(JSON.stringify(batchResult, null, 2))}
                        className={`text-xs ${current.buttonSecondary} px-3 py-1.5 rounded-lg transition-colors flex-1 sm:flex-initial`}
                      >
                        Copy
                      </button>
                      <button
                        onClick={() => downloadJSON(batchResult, `pharmaguard_batch_${batchResult.patient_id}.json`)}
                        className={`text-xs ${current.buttonSecondary} px-3 py-1.5 rounded-lg transition-colors flex-1 sm:flex-initial`}
                      >
                        Download
                      </button>
                    </div>
                  </div>
                  <div className={`p-3 sm:p-4 overflow-x-auto max-h-96 overflow-y-auto ${current.jsonBg}`}>
                    <pre className={`text-xs font-mono ${current.codeText}`}>
                      {JSON.stringify(batchResult, null, 2)}
                    </pre>
                  </div>
                </div>
              </div>
            ) : result && (
              <div className="space-y-6">
                {/* Risk Assessment Card */}
                <div className={`${current.card} rounded-2xl border ${current.border} p-4 sm:p-6`}>
                  {/* Header with risk badge */}
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6">
                    <div>
                      <p className={`text-xs ${current.textMuted} uppercase tracking-wider mb-1`}>Risk Assessment</p>
                      <div className="flex flex-wrap items-center gap-3">
                        <h2 className="text-2xl font-semibold">
                          {result.risk_assessment?.risk_label}
                        </h2>
                        <span className={`px-2 py-1 rounded-md text-xs font-medium ${getRiskBadge(result.risk_assessment?.risk_label).bg} ${getRiskBadge(result.risk_assessment?.risk_label).text}`}>
                          {getRiskBadge(result.risk_assessment?.risk_label).icon} {result.risk_assessment?.severity}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Gene Info Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
                    <div className={`${current.inputBg} p-4 rounded-xl border border-sky-100`}>
                      <p className={`text-xs ${current.textMuted} mb-1`}>Primary Gene</p>
                      <p className="font-mono text-lg break-all">{result.pharmacogenomic_profile?.primary_gene}</p>
                    </div>
                    <div className={`${current.inputBg} p-4 rounded-xl border border-sky-100`}>
                      <p className={`text-xs ${current.textMuted} mb-1`}>Phenotype</p>
                      <p className="font-mono text-lg">{result.pharmacogenomic_profile?.phenotype}</p>
                    </div>
                    <div className={`${current.inputBg} p-4 rounded-xl border border-sky-100`}>
                      <p className={`text-xs ${current.textMuted} mb-1`}>Diplotype</p>
                      <p className="font-mono text-lg">{result.pharmacogenomic_profile?.diplotype}</p>
                    </div>
                  </div>

                  {/* Activity Score Breakdown */}
                  {result.pharmacogenomic_profile?.activity_score_breakdown && (
                    <div className={`${current.inputBg} p-4 rounded-xl border border-sky-100 mb-6`}>
                      <p className={`text-xs ${current.textMuted} uppercase tracking-wider mb-3`}>
                        Genotype to Phenotype Activity Score
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                        <div className="p-3 rounded-lg bg-black/5 dark:bg-white/5">
                          <p className={`text-xs ${current.textMuted}`}>Allele 1</p>
                          <p className="font-mono">
                            {result.pharmacogenomic_profile.activity_score_breakdown.allele_1?.allele}{" -> "}
                            {result.pharmacogenomic_profile.activity_score_breakdown.allele_1?.activity_value}
                          </p>
                        </div>
                        <div className="p-3 rounded-lg bg-black/5 dark:bg-white/5">
                          <p className={`text-xs ${current.textMuted}`}>Allele 2</p>
                          <p className="font-mono">
                            {result.pharmacogenomic_profile.activity_score_breakdown.allele_2?.allele}{" -> "}
                            {result.pharmacogenomic_profile.activity_score_breakdown.allele_2?.activity_value}
                          </p>
                        </div>
                        <div className="p-3 rounded-lg bg-black/5 dark:bg-white/5">
                          <p className={`text-xs ${current.textMuted}`}>Total Score</p>
                          <p className="font-mono font-semibold">
                            {result.pharmacogenomic_profile.activity_score_breakdown.total_activity_score} ={" "}
                            {result.pharmacogenomic_profile.activity_score_breakdown.effective_phenotype ||
                              result.pharmacogenomic_profile.activity_score_breakdown.derived_phenotype}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Metabolic Blockade Visualizer */}
                  <div className={`${current.inputBg} p-4 rounded-xl border border-sky-100 mb-6`}>
                    <p className={`text-xs ${current.textMuted} uppercase tracking-wider mb-3`}>
                      Metabolic Blockade Visualizer
                    </p>
                    {result.clinical_recommendation?.metabolic_blockade?.pathway_type === "prodrug_activation" ? (
                      <div className="flex items-center gap-2 text-sm font-mono flex-wrap">
                        <span className="px-2 py-1 rounded bg-blue-100 dark:bg-blue-900/30">Drug</span>
                        <span>{"->"}</span>
                        <span
                          className={`px-2 py-1 rounded ${
                            result.clinical_recommendation?.metabolic_blockade?.status === "activation_blocked"
                              ? "bg-red-200 dark:bg-red-900/40"
                              : "bg-emerald-100 dark:bg-emerald-900/30"
                          }`}
                        >
                          Enzyme
                        </span>
                        <span>
                          {result.clinical_recommendation?.metabolic_blockade?.status === "activation_blocked" ? "X" : "->"}
                        </span>
                        <span className="px-2 py-1 rounded bg-violet-100 dark:bg-violet-900/30">Active Metabolite</span>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2 text-sm font-mono flex-wrap">
                          <span className="px-2 py-1 rounded bg-blue-100 dark:bg-blue-900/30">Drug</span>
                          <span>{"->"}</span>
                          <span
                            className={`px-2 py-1 rounded ${
                              result.clinical_recommendation?.metabolic_blockade?.status === "clearance_blocked"
                                ? "bg-red-200 dark:bg-red-900/40"
                                : "bg-emerald-100 dark:bg-emerald-900/30"
                            }`}
                          >
                            Enzyme
                          </span>
                          <span>{"->"}</span>
                          <span className="px-2 py-1 rounded bg-slate-200 dark:bg-slate-700">Cleared</span>
                        </div>
                        {result.clinical_recommendation?.metabolic_blockade?.status === "clearance_blocked" && (
                          <div className="w-full h-2 bg-gray-200 dark:bg-gray-700 rounded">
                            <div className="h-2 w-4/5 bg-red-500 rounded"></div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Clinical Recommendation - Alert Banner */}
                  <div className={`mb-6 p-4 rounded-xl flex items-start gap-3 shadow-sm ${
                    result.risk_assessment?.risk_label === 'Toxic' || result.risk_assessment?.risk_label === 'Ineffective'
                      ? theme === 'light' ? 'bg-red-50 border-l-4 border-red-500' : 'bg-red-950/30 border-l-4 border-red-500'
                      : result.risk_assessment?.risk_label === 'Adjust Dosage'
                      ? theme === 'light' ? 'bg-amber-50 border-l-4 border-amber-500' : 'bg-amber-950/30 border-l-4 border-amber-500'
                      : theme === 'light' ? 'bg-gray-50 border-l-4 border-gray-400' : 'bg-[#25252D] border-l-4 border-[#4A4A4A]'
                  }`}>
                    <span className="text-xl flex-shrink-0">
                      {result.risk_assessment?.risk_label === 'Toxic' ? '⛔' :
                       result.risk_assessment?.risk_label === 'Ineffective' ? '✗' :
                       result.risk_assessment?.risk_label === 'Adjust Dosage' ? '⚠️' : 'ℹ️'}
                    </span>
                    <div>
                      <p className={`text-xs ${current.textMuted} mb-1`}>Clinical Recommendation</p>
                      <p className="text-sm font-medium">{result.clinical_recommendation?.action}</p>
                      <p className={`text-xs ${current.textMuted} mt-1`}>{result.clinical_recommendation?.guideline_source}</p>
                      {result.clinical_recommendation?.ddgi_assessment?.applied && (
                        <p className="text-xs text-amber-700 dark:text-amber-400 mt-2">
                          DDGI phenoconversion applied from concomitant medications.
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Detected Variants */}
                  {result.pharmacogenomic_profile?.detected_variants?.length > 0 && (
                    <div className="mb-6">
                      <p className={`text-xs ${current.textMuted} uppercase tracking-wider mb-3`}>Detected Variants</p>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {result.pharmacogenomic_profile.detected_variants.slice(0, 8).map((v: DetectedVariant, i: number) => (
                          <a
                            key={i}
                            href={`https://www.ncbi.nlm.nih.gov/snp/${v.rsid}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`${current.inputBg} p-2 sm:p-3 rounded-xl border border-sky-100 hover:bg-opacity-80 transition-all duration-300 hover:-translate-y-0.5 group`}
                          >
                            <div className={`font-mono text-xs ${current.accent} group-hover:${theme === 'light' ? 'text-blue-800' : 'text-white'} mb-1 truncate`}>{v.rsid}</div>
                            <div className={`text-xs ${current.textMuted} truncate`}>{v.gene}</div>
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Comprehensive Panel */}
                  {result.comprehensive_panel && (
                    <div className="mb-6">
                      <p className={`text-xs ${current.textMuted} uppercase tracking-wider mb-3`}>Comprehensive Drug Panel</p>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        {Object.entries(result.comprehensive_panel).map(([drugName, data]) => {
                          const badge = getRiskBadge(data.risk_label);
                          return (
                            <div key={drugName} className={`${current.inputBg} p-3 sm:p-4 rounded-lg`}>
                              <div className="font-medium text-sm mb-2 truncate">{drugName}</div>
                              <div className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${badge.bg} ${badge.text} mb-2`}>
                                <span>{badge.icon}</span>
                                <span className="truncate">{data.risk_label}</span>
                              </div>
                              <div className={`text-xs ${current.textMuted} truncate`}>{data.gene}</div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* AI Explanation with Structured Citations */}
                  <div className={`${current.inputBg} p-4 rounded-xl border border-sky-100`}>
                    <p className={`text-xs ${current.textMuted} uppercase tracking-wider mb-2`}>AI Generated Mechanism</p>
                    <p className={`text-sm ${current.textSecondary} mb-2 italic`}> &quot;{result.llm_generated_explanation?.summary}&quot;</p>
                    <p className={`text-sm ${current.textMuted} leading-relaxed mb-3`}>{result.llm_generated_explanation?.mechanism}</p>
                    
                    {/* Variant Citations - Grid of clickable cards */}
                    {result.llm_generated_explanation?.variant_citations && result.llm_generated_explanation.variant_citations.length > 0 && (
                      <div className="mt-4 pt-4 border-t border-blue-200 dark:border-blue-800">
                        <p className={`text-xs font-medium text-blue-600 dark:text-blue-400 mb-3 flex items-center gap-1`}>
                          <span>🧬</span> Detected Variants ({result.llm_generated_explanation.variant_citations.length})
                        </p>
                        <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                          {result.llm_generated_explanation.variant_citations.map((variant: VariantCitation, idx: number) => (
                            <a
                              key={idx}
                              href={variant.dbSNP_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="bg-blue-50 dark:bg-blue-900/20 hover:bg-blue-100 dark:hover:bg-blue-900/40 p-3 rounded-lg transition-all group"
                            >
                              <div className="font-mono text-xs text-blue-700 dark:text-blue-300 group-hover:text-blue-800 dark:group-hover:text-blue-200 mb-1">
                                {variant.rsid}
                              </div>
                              <div className="text-xs text-gray-600 dark:text-gray-400">
                                {variant.gene} • {variant.allele || '?'}
                              </div>
                              <div className="text-xs text-gray-500 dark:text-gray-500 mt-1">
                                {variant.function || 'Variant'}
                              </div>
                            </a>
                          ))}
                        </div>
                      </div>
                    )}
                    
                    {/* Guideline Citations - Source links */}
                    {result.llm_generated_explanation?.guideline_citations && result.llm_generated_explanation.guideline_citations.length > 0 && (
                      <div className="mt-4 pt-4 border-t border-blue-200 dark:border-blue-800">
                        <p className={`text-xs font-medium text-blue-600 dark:text-blue-400 mb-3 flex items-center gap-1`}>
                          <span>📘</span> Clinical Guidelines
                        </p>
                        <div className="space-y-2">
                          {result.llm_generated_explanation.guideline_citations.map((guideline: GuidelineCitation, idx: number) => (
                            <div key={idx} className="bg-gray-50 dark:bg-gray-800/50 p-3 rounded-lg">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <p className="text-xs font-medium text-gray-800 dark:text-gray-200">
                                    {guideline.source}
                                  </p>
                                  {guideline.phenotype && (
                                    <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                                      Phenotype: {guideline.phenotype} • Gene: {guideline.gene}
                                    </p>
                                  )}
                                </div>
                                {guideline.url && (
                                  <a
                                    href={guideline.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-xs bg-blue-600 text-white px-3 py-1 rounded hover:bg-blue-700 transition-colors flex-shrink-0"
                                  >
                                    View Source
                                  </a>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Single Drug JSON Output */}
                <div className={`${current.card} rounded-2xl border ${current.border} overflow-hidden`}>
                  <div className={`${current.inputBg} px-4 sm:px-5 py-3 border-b ${current.border} flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3`}>
                    <div className="flex items-center gap-3">
                      <span className={`text-xs font-mono ${current.textMuted}`}>JSON Output</span>
                      <span className="text-xs bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300 px-2 py-0.5 rounded-full">
                        Zero-Retention
                      </span>
                    </div>
                    <div className="flex gap-2 w-full sm:w-auto">
                      <button
                        onClick={() => generatePDF()}
                        className={`text-xs ${current.buttonSecondary} px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1 flex-1 sm:flex-initial justify-center`}
                      >
                        <span>📄</span> PDF
                      </button>
                      <button
                        onClick={() => copyToClipboard(JSON.stringify(result, null, 2))}
                        className={`text-xs ${current.buttonSecondary} px-3 py-1.5 rounded-lg transition-colors flex-1 sm:flex-initial`}
                      >
                        Copy
                      </button>
                      <button
                        onClick={() => downloadJSON(result, `pharmaguard_${result.drug}_${result.patient_id}.json`)}
                        className={`text-xs ${current.buttonSecondary} px-3 py-1.5 rounded-lg transition-colors flex-1 sm:flex-initial`}
                      >
                        Download
                      </button>
                    </div>
                  </div>
                  <div className={`p-3 sm:p-4 overflow-x-auto max-h-96 overflow-y-auto ${current.jsonBg}`}>
                    <pre className={`text-xs font-mono ${current.codeText}`}>
                      {JSON.stringify(result, null, 2)}
                    </pre>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Privacy Toast */}
      {showPrivacyToast && (
        <div className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 bg-gradient-to-r from-emerald-100 to-green-100 dark:bg-green-900/90 text-green-800 dark:text-green-200 px-4 sm:px-6 py-3 sm:py-4 rounded-2xl shadow-2xl border border-green-300 dark:border-green-700 flex items-center gap-3 animate-slide-up z-50 max-w-[90vw] sm:max-w-md">
          <span className="text-2xl flex-shrink-0">🔒</span>
          <div>
            <p className="font-medium">Privacy Protected</p>
            <p className="text-xs sm:text-sm opacity-80">VCF parsed in-memory • Data purged from server</p>
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className={`border-t ${current.border} mt-8 sm:mt-12 py-4 sm:py-6`}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 text-center">
          <p className={`text-xs ${current.textMuted}`}>
            PharmaGuard — RIFT 2026 • CPIC Guidelines • Zero-Retention Architecture • Clinical Decision Support
          </p>
        </div>
      </footer>

      <style jsx>{`
        @keyframes slide-up {
          from {
            transform: translateY(100%);
            opacity: 0;
          }
          to {
            transform: translateY(0);
            opacity: 1;
          }
        }
        @keyframes fade-in {
          from {
            transform: translateY(10px);
            opacity: 0;
          }
          to {
            transform: translateY(0);
            opacity: 1;
          }
        }
        .animate-slide-up {
          animation: slide-up 0.3s ease-out;
        }
        .animate-fade-in {
          animation: fade-in 0.55s ease-out both;
        }
        .animation-delay-120 {
          animation-delay: 120ms;
        }
      `}</style>
    </div>
  );
}
