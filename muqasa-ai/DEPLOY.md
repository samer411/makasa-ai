# Muqasa AI — deployment checklist

This version keeps your existing Railway/Gemini backend design and adds the full form-fill schema.

## 1. Gemini API key (free tier)

1. Open https://aistudio.google.com/app/apikey
2. Sign in with a Google account and create an API key.
3. Copy the key.

## 2. Update the Railway backend

Replace the current service code with `backend/server.py` from this folder.

Install `backend/requirements.txt`:

```txt
fastapi>=0.115
uvicorn[standard]>=0.30
python-multipart>=0.0.9
requests>=2.32
pymupdf>=1.24
```

> The old `openai` dependency is no longer required by this backend.

Railway Variables:

| Variable | Value | Notes |
| --- | --- | --- |
| `GEMINI_API_KEY` | your key from step 1 | required |
| `GEMINI_MODELS` | `gemini-2.5-flash,gemini-2.0-flash` | default; tried in order |
| `LF_ORIGIN` | exact form origin(s) | e.g. `https://forms.nile.edu`; comma-separated for multiple |
| `MAX_PAGES` | `4` | pages rasterized per PDF when `GEMINI_PDF_DIRECT=0` |
| `PDF_ZOOM` | `1.5` | rasterization quality |
| `MAX_FILES` | `3` | transcript + certificate + bylaws |
| `GEMINI_PDF_DIRECT` | `0` | set to `1` to send original PDF bytes to Gemini |

For quick testing only you may set `LF_ORIGIN=*`, but set the exact Laserfiche origin before going live.

## 3. Verify the API

```bash
curl https://makasa-ai-production.up.railway.app/health
```

Expected: `"schema": "full"` and `"key_configured": true`.

Test extraction:

```bash
curl -F "files=@transcript.pdf" \
     -F "files=@certificate.pdf" \
     -F "files=@bylaws.pdf" \
     -F "mode=full" \
     https://makasa-ai-production.up.railway.app/api/extract
```

The response must contain all keys listed in `API-CONTRACT.md`, including `student`, `qualifications`, `high_school`, `transfer`, `passed`, and `exempted`.

## 4. Update the Laserfiche form

1. Form Designer → **Settings → Form JavaScript**
2. Replace the old script with `form-javascript.js`
3. Save and publish.

## 5. Test in the form

1. Open the published form.
2. Upload the transcript, high-school certificate, and bylaws in `Field160` / `Field131`.
3. Wait for the `AI transcript & bylaws analysis` box to say **Done**.
4. Review every page before submitting.
5. Browser console test: `window.__lfAiRun()`

## Notes

- The form script watches both upload fields, de-duplicates files, and sends up to 3 files.
- Submit is blocked while the API request is running.
- Arabic-only fields reject Latin letters and Western digits, so the script converts digits and strips invalid characters.
- If values are overwritten by Laserfiche lookup rules, the script re-applies them after 1.5 seconds (`REASSERT_MS`).
- `Field121` (total credits) is usually a formula; the script only fills it if the formula is empty/zero.
- The API key stays in Railway. It is never placed in the browser JavaScript.
