import base64
import json
import os

import pymupdf                   # PyMuPDF (used when PDF_DIRECT is off)
import requests
from fastapi import FastAPI, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware

# ---------------- Configuration (environment variables) ----------------
API_KEY = os.getenv("GEMINI_API_KEY")
# Do not crash at startup: /health will report whether the key is configured.

# Try these stable, free-tier models in order. Avoid preview/exp models.
MODELS = [m.strip() for m in os.getenv(
    "GEMINI_MODELS", "gemini-2.5-flash,gemini-2.0-flash"
).split(",") if m.strip()]

BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

# Comma-separated list of exact form origins, e.g. http://forms.nile.edu,https://forms.nile.edu
ALLOWED_ORIGINS = [o.strip() for o in os.getenv(
    "LF_ORIGIN", "http://your-laserfiche-server"
).split(",") if o.strip()]

MAX_PAGES = int(os.getenv("MAX_PAGES", "4"))
ZOOM = float(os.getenv("PDF_ZOOM", "1.5"))
MAX_FILES = int(os.getenv("MAX_FILES", "3"))

# Send original PDF bytes straight to Gemini (better OCR, bigger request).
# Set to "1" if your scans are not too large. Otherwise we rasterize pages.
PDF_DIRECT = os.getenv("GEMINI_PDF_DIRECT", "0") == "1"

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---------------- Bilingual full-schema prompt ----------------
PROMPT = r"""You read scanned university transfer / equivalence documents written in BOTH Arabic and English.

The uploaded files are up to 3 documents: the student transcript, the high-school certificate, and one or two bylaws / school documents.

Extract every value you can see and return ONLY a JSON object with exactly these keys:

{
  "student_id": "",
  "student_program": "Graduate" | "Undergraduate" | "",
  "student": [
    {"student_name": "", "nationality": ""}
  ],
  "qualifications": [
    {"qualification": "", "year": ""}
  ],
  "high_school": [
    {"score": "", "percentage": ""}
  ],
  "transfer": {
    "university_from": "",
    "university_to": "",
    "school_from": "",
    "school_to": "",
    "program_from": "",
    "program_to": "",
    "academic_year_from": "",
    "academic_year_to": ""
  },
  "passed": [
    {"code": "", "name": "", "grade": "", "hours": "", "desc": ""}
  ],
  "exempted": [
    {"code": "", "name": "", "grade": "", "hours": "", "desc": ""}
  ],
  "comments": ""
}

BILINGUAL RULES (very important):
- Read BOTH Arabic and English text, including cells that mix both languages.
- Copy Arabic exactly in Arabic script. Do NOT transliterate it.
- Course codes, grades, percentages and numbers are language-neutral — copy them exactly.
- For student_name, nationality, qualification, university_from/to, school_from/to, program_from/to and academic_year_from/to: write Arabic script. If a value appears only in English, translate it to Arabic; do not leave Latin letters in those values.
- For course name and desc: keep the source language exactly as written (Arabic, English, or both). Do NOT translate course names.
- If a cell contains both languages in a course field, keep both in the same string.
- Unreadable or missing value -> "" ; absent section -> [].

FIELD MAPPING:
- student_id = Student ID / الرقم الجامعي / رقم الطالب
- student_program = "Undergraduate" for بكالوريوس / ليسانس / Bachelor; "Graduate" for ماجستير / دكتوراه / Master / PhD. If unclear, use "".
- student_name = Student Name / اسم الطالب
- nationality = Nationality / الجنسية
- qualification = Obtained qualification / المؤهل الحاصل عليه / الشهادة الحاصلة عليها
- year = Year of obtaining the qualification / سنة الحصول على المؤهل (use Arabic-Indic digits if present, e.g. ٢٠٢٠)
- score = High-school score / درجة الثانوية العامة
- percentage = Percentage / النسبة المئوية (e.g. ٩٨٪)
- university_from = Transferring university / الجامعة المحوّل منها
- university_to = Receiving university / الجامعة المحوّل إليها
- school_from = Transferring school/faculty / الكلية المحوّل منها
- school_to = Receiving school/faculty / الكلية المحوّل إليها
- program_from = Program at transferring university / البرنامج المحوّل منه
- program_to = Program at receiving university / البرنامج المحوّل إليه
- academic_year_from = Academic year/level at transferring university / السنة أو المستوى المحوّل منه
- academic_year_to = Academic year/level at receiving university / السنة أو المستوى المحوّل إليه

COURSE TABLES:
- "passed" = Courses Passed by the Student at the Transferring University /
  مقررات درسها الطالب بنجاح في الجامعة المحول منها
- "exempted" = Equivalent Courses Exempted for the Student at the Receiving University /
  مقررات مناظرة أعفي منها الطالب في الجامعة المحول إليها

For every course object:
- code  = Course Code / الرقم الكودي للمقرر
- name  = Course Name / اسم المقرر
- grade = Grade / التقدير
- hours = Credit Hours or Semester / الساعات أو الفصل الدراسي (digits only when possible)
- desc  = Brief Course Description / وصف مختصر للمقرر

- comments = any note, warning, or unclear item worth reviewer attention. Otherwise "".

No markdown, no explanation — only JSON."""


# ---------------- Helpers ----------------
def render_pdf(data: bytes):
    """Rasterize the first MAX_PAGES pages of a PDF into PNG bytes."""
    doc = pymupdf.open(stream=data, filetype="pdf")
    return [
        p.get_pixmap(matrix=pymupdf.Matrix(ZOOM, ZOOM)).tobytes("png")
        for p in list(doc)[:MAX_PAGES]
    ]


def parse_model_json(text: str):
    text = text.strip()
    if text.startswith("```"):
        text = text.strip("`").strip()
        if text.lower().startswith("json"):
            text = text[4:].strip()
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        text = text[start:end + 1]
    return json.loads(text)


def ask_gemini(parts):
    """Try each configured Gemini model until one returns valid JSON."""
    if not API_KEY:
        raise RuntimeError(
            "GEMINI_API_KEY is not set on the server. "
            "Add it in Railway Variables and redeploy."
        )
    last_error = None
    for model in MODELS:
        try:
            r = requests.post(
                BASE_URL.format(model=model),
                params={"key": API_KEY},
                json={
                    "contents": [{"role": "user", "parts": parts}],
                    "generationConfig": {
                        "responseMimeType": "application/json",
                        "temperature": 0,
                    },
                },
                timeout=300,
            )
            if not r.ok:
                raise RuntimeError("HTTP %s: %s" % (r.status_code, r.text[:500]))
            body = r.json()
            if "candidates" not in body or not body["candidates"]:
                raise RuntimeError("No candidates returned: %s" % json.dumps(body)[:500])
            text = body["candidates"][0]["content"]["parts"][0]["text"]
            return parse_model_json(text)
        except Exception as e:
            last_error = e
            print("[warn] model %s failed: %s" % (model, e))
    raise last_error


def normalize_program(value):
    s = str(value or "").lower()
    if any(k in s for k in ["undergrad", "bachelor", "بكالوريوس", "ليسانس"]):
        return "Undergraduate"
    if any(k in s for k in ["graduat", "master", "ph.d", "phd", "ماجستير", "دكتوراه", "عليا"]):
        return "Graduate"
    return ""


def as_text(value):
    return "" if value is None else str(value)


def as_list(value):
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        return [value]
    return []


def normalize_courses(value):
    rows = []
    for row in as_list(value):
        if not isinstance(row, dict):
            continue
        rows.append({
            "code": as_text(row.get("code")),
            "name": as_text(row.get("name")),
            "grade": as_text(row.get("grade")),
            "hours": as_text(row.get("hours")),
            "desc": as_text(row.get("desc")),
        })
    return rows


def normalize(data):
    """Always return the exact schema expected by form-javascript.js."""
    data = data if isinstance(data, dict) else {}

    transfer = data.get("transfer") if isinstance(data.get("transfer"), dict) else {}
    transfer_keys = [
        "university_from", "university_to",
        "school_from", "school_to",
        "program_from", "program_to",
        "academic_year_from", "academic_year_to",
    ]

    program = as_text(data.get("student_program")).strip()
    if program not in ("Graduate", "Undergraduate"):
        program = normalize_program(program or data.get("qualification"))

    return {
        "student_id": as_text(data.get("student_id")),
        "student_program": program,
        "student": [
            {
                "student_name": as_text(r.get("student_name")),
                "nationality": as_text(r.get("nationality")),
            }
            for r in as_list(data.get("student"))
            if isinstance(r, dict)
        ],
        "qualifications": [
            {
                "qualification": as_text(r.get("qualification")),
                "year": as_text(r.get("year")),
            }
            for r in as_list(data.get("qualifications"))
            if isinstance(r, dict)
        ],
        "high_school": [
            {
                "score": as_text(r.get("score")),
                "percentage": as_text(r.get("percentage")),
            }
            for r in as_list(data.get("high_school"))
            if isinstance(r, dict)
        ],
        "transfer": {k: as_text(transfer.get(k)) for k in transfer_keys},
        "passed": normalize_courses(data.get("passed")),
        "exempted": normalize_courses(data.get("exempted")),
        "comments": as_text(data.get("comments")),
    }


# ---------------- Endpoints ----------------
@app.get("/health")
def health():
    return {
        "ok": True,
        "provider": "gemini",
        "models": MODELS,
        "key_configured": bool(API_KEY),
        "max_files": MAX_FILES,
        "schema": "full",
    }


@app.post("/api/extract")
async def extract(
    files: list[UploadFile] = File(...),
    mode: str = Form("full"),
):
    parts = [{"text": PROMPT}]

    for f in files[:MAX_FILES]:
        raw = await f.read()
        name = (f.filename or "").lower()
        if name.endswith(".pdf"):
            if PDF_DIRECT:
                parts.append({
                    "inline_data": {
                        "mime_type": "application/pdf",
                        "data": base64.b64encode(raw).decode(),
                    }
                })
            else:
                for img in render_pdf(raw):
                    parts.append({
                        "inline_data": {
                            "mime_type": "image/png",
                            "data": base64.b64encode(img).decode(),
                        }
                    })
        else:
            mime = f.content_type or "image/png"
            parts.append({
                "inline_data": {
                    "mime_type": mime,
                    "data": base64.b64encode(raw).decode(),
                }
            })

    out = ask_gemini(parts)
    return normalize(out)
