# Muqasa AI extraction API contract

Endpoint used by `form-javascript.js`:

`POST https://makasa-ai-production.up.railway.app/api/extract`

Request: `multipart/form-data`

- `files` — one or more PDF or image files (usually 3: transcript + high-school certificate + bylaws)
- `mode=full` — accepted by the backend; ignored by the extraction prompt

The backend normalizes the Gemini response so every key below is always present, with `""`, `[]`, or `{}` when data is missing.

Response: `application/json`

```json
{
  "student_id": "202412345",
  "student_program": "Graduate",
  "student": [
    {
      "student_name": "أحمد محمد علي",
      "nationality": "مصري"
    }
  ],
  "qualifications": [
    {
      "qualification": "بكالوريوس علوم حاسب",
      "year": "٢٠٢٠"
    }
  ],
  "high_school": [
    {
      "score": "٤٩٠",
      "percentage": "٩٨٪"
    }
  ],
  "transfer": {
    "university_from": "جامعة القاهرة",
    "university_to": "الجامعة الأمريكية بالقاهرة",
    "school_from": "كلية الحاسبات والمعلومات",
    "school_to": "كلية إدارة الأعمال",
    "program_from": "نظم معلومات إدارية",
    "program_to": "تكنولوجيا المعلومات",
    "academic_year_from": "٢٠١٩/٢٠٢٠",
    "academic_year_to": "٢٠٢١/٢٠٢٢"
  },
  "passed": [
    {
      "code": "CS101",
      "name": "Introduction to Programming",
      "grade": "A",
      "hours": "3",
      "desc": "Passed at origin university"
    }
  ],
  "exempted": [
    {
      "code": "CS201",
      "name": "Data Structures",
      "grade": "B+",
      "hours": "3",
      "desc": "Equivalent at destination"
    }
  ],
  "comments": "Any notes from the documents"
}
```

## Notes

- `student_id`, `student_program`, `student`, `qualifications`, `high_school`, `transfer`, `comments` are the new fields needed for full auto-fill.
- `passed` and `exempted` keep the existing table mapping and may be returned as before.
- The JS normalizes Arabic-Indic digits (`٠١٢٣٤٥٦٧٨٩`) to Western digits for IDs/hours and converts Western digits to Arabic-Indic for Arabic-only fields.
- Arabic-only fields (names, nationalities, school/university/program names) must be Arabic text in the API response. If the source is English, translate to Arabic before returning.
- `student_program` should be one of `Graduate` / `Undergraduate`. `qualification` is used as fallback text if absent.
- `passed` and `exempted` values are mapped to `Equivalent_Courses_Table` columns:
  - `passed`: `code → Field13`, `name → Field14`, `grade → Field23`, `hours → Field15`, `desc → Field16`
  - `exempted`: `code → Field17`, `name → Field18`, `grade → Field24`, `hours → Field19`, `desc → Field20`
- Table columns filled by the new script:
  - `Student_Name_Nationality`: `student_name → Field2`, `nationality → Field6`
  - `ObtainedQualification_Year_Table`: `qualification → Field29`, `year → Field31`
  - `High_School_Score_Percentage_Table`: `score → Field35`, `percentage → Field37`
  - `University_Transferred_from_to_Table`: `university_from → Field41`, `university_to → Field43`
  - `School_Transferred_from_to_table`: `school_from → Field47`, `school_to → Field49`
  - `Program_Transferred_from_to_table`: `program_from → Field147`, `program_to → Field149`
  - `Academic_Year_Level_of_transfer_to_transfer_Table`: `academic_year_from → Field53`, `academic_year_to → Field55`
- The script also watches `Field131` (`School_Bylaws`) in addition to `Field160` (`TranscriptFiles`), de-duplicates files, and sends all selected files together.
- CORS must allow the Laserfiche Forms domain (or `*`).
