"""NotebookLM Web Dashboard — FastAPI backend.

Provides a REST API that bridges the web frontend to the NotebookLM services layer.
Run with: python web/server.py
"""

import json
import logging
import os
import shutil
import sys
import tempfile
import threading
import traceback
from pathlib import Path
from typing import Optional

# Add project src to path
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from notebooklm_tools.core.client import NotebookLMClient, extract_cookies_from_chrome_export
from notebooklm_tools.core.auth import load_cached_tokens
from notebooklm_tools.services import ServiceError, ValidationError, NotFoundError
from notebooklm_tools.services import notebooks as nb_svc
from notebooklm_tools.services import sources as src_svc
from notebooklm_tools.services import chat as chat_svc
from notebooklm_tools.services import studio as studio_svc
from notebooklm_tools.services import notes as notes_svc
from notebooklm_tools.services import sharing as share_svc
from notebooklm_tools.services import research as research_svc
from notebooklm_tools.services import downloads as dl_svc

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("web.server")

# ---------------------------------------------------------------------------
# Client singleton
# ---------------------------------------------------------------------------
_client: NotebookLMClient | None = None
_lock = threading.Lock()


def get_client() -> NotebookLMClient:
    """Get or create the NotebookLM API client."""
    global _client
    if _client is not None:
        return _client
    with _lock:
        if _client is not None:
            return _client

        cookie_header = os.environ.get("NOTEBOOKLM_COOKIES", "")
        csrf_token = os.environ.get("NOTEBOOKLM_CSRF_TOKEN", "")
        session_id = os.environ.get("NOTEBOOKLM_SESSION_ID", "")
        build_label = ""

        if cookie_header:
            cookies = extract_cookies_from_chrome_export(cookie_header)
        else:
            cached = load_cached_tokens()
            if cached:
                cookies = cached.cookies
                csrf_token = csrf_token or cached.csrf_token
                session_id = session_id or cached.session_id
                build_label = cached.build_label or ""
            else:
                raise RuntimeError(
                    "No authentication found. Run 'nlm login' first, "
                    "or set NOTEBOOKLM_COOKIES env variable."
                )

        _client = NotebookLMClient(
            cookies=cookies,
            csrf_token=csrf_token,
            session_id=session_id,
            build_label=build_label,
        )
    return _client


# ---------------------------------------------------------------------------
# FastAPI app
# ---------------------------------------------------------------------------
app = FastAPI(title="NotebookLM Dashboard", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Serve static files
static_dir = Path(__file__).parent / "static"
static_dir.mkdir(parents=True, exist_ok=True) # <-- PARCHE: Crear si no existe en la nube
app.mount("/static", StaticFiles(directory=str(static_dir)), name="static")


def _error(exc: Exception) -> JSONResponse:
    """Convert service errors to proper JSON responses."""
    if isinstance(exc, ValidationError):
        return JSONResponse(status_code=422, content={"error": str(exc), "type": "validation"})
    if isinstance(exc, NotFoundError):
        return JSONResponse(status_code=404, content={"error": str(exc), "type": "not_found"})
    if isinstance(exc, ServiceError):
        return JSONResponse(status_code=500, content={"error": str(exc), "type": "service"})
    logger.error(traceback.format_exc())
    return JSONResponse(status_code=500, content={"error": str(exc), "type": "unknown"})


# ---------------------------------------------------------------------------
# Routes — Pages
# ---------------------------------------------------------------------------
@app.get("/")
async def index():
    return FileResponse(str(static_dir / "index.html"))


# ---------------------------------------------------------------------------
# Routes — Auth / Health
# ---------------------------------------------------------------------------
@app.get("/api/health")
async def health():
    try:
        client = get_client()
        return {"status": "connected", "message": "Authenticated to NotebookLM"}
    except Exception as e:
        return JSONResponse(status_code=503, content={"status": "disconnected", "message": str(e)})


# ---------------------------------------------------------------------------
# Routes — Notebooks
# ---------------------------------------------------------------------------
@app.get("/api/notebooks")
async def list_notebooks(max_results: int = 100):
    try:
        return nb_svc.list_notebooks(get_client(), max_results=max_results)
    except Exception as e:
        return _error(e)


@app.get("/api/notebooks/{notebook_id}")
async def get_notebook(notebook_id: str):
    try:
        return nb_svc.get_notebook(get_client(), notebook_id)
    except Exception as e:
        return _error(e)


@app.get("/api/notebooks/{notebook_id}/summary")
async def describe_notebook(notebook_id: str):
    try:
        return nb_svc.describe_notebook(get_client(), notebook_id)
    except Exception as e:
        return _error(e)


class CreateNotebookReq(BaseModel):
    title: str = ""


@app.post("/api/notebooks")
async def create_notebook(req: CreateNotebookReq):
    try:
        return nb_svc.create_notebook(get_client(), title=req.title)
    except Exception as e:
        return _error(e)


class RenameNotebookReq(BaseModel):
    new_title: str


@app.put("/api/notebooks/{notebook_id}/rename")
async def rename_notebook(notebook_id: str, req: RenameNotebookReq):
    try:
        return nb_svc.rename_notebook(get_client(), notebook_id, req.new_title)
    except Exception as e:
        return _error(e)


@app.delete("/api/notebooks/{notebook_id}")
async def delete_notebook(notebook_id: str):
    try:
        return nb_svc.delete_notebook(get_client(), notebook_id)
    except Exception as e:
        return _error(e)


# ---------------------------------------------------------------------------
# Routes — Sources
# ---------------------------------------------------------------------------
class AddSourceReq(BaseModel):
    source_type: str  # url, text, drive, file
    url: Optional[str] = None
    text: Optional[str] = None
    title: Optional[str] = None
    document_id: Optional[str] = None
    doc_type: str = "doc"


@app.post("/api/notebooks/{notebook_id}/sources")
async def add_source(notebook_id: str, req: AddSourceReq):
    try:
        return src_svc.add_source(
            get_client(), notebook_id,
            source_type=req.source_type,
            url=req.url, text=req.text, title=req.title,
            document_id=req.document_id, doc_type=req.doc_type,
        )
    except Exception as e:
        return _error(e)


@app.post("/api/notebooks/{notebook_id}/sources/upload")
async def upload_source(notebook_id: str, file: UploadFile = File(...)):
    """Upload a local file as a source (PDF, TXT, etc.)."""
    tmp_dir = tempfile.mkdtemp(prefix="nlm_upload_")
    try:
        # Save uploaded file to temp location
        tmp_path = os.path.join(tmp_dir, file.filename or "upload")
        with open(tmp_path, "wb") as f:
            shutil.copyfileobj(file.file, f)

        result = src_svc.add_source(
            get_client(), notebook_id,
            source_type="file",
            file_path=tmp_path,
        )
        return result
    except Exception as e:
        return _error(e)
    finally:
        # Cleanup temp files
        shutil.rmtree(tmp_dir, ignore_errors=True)


@app.delete("/api/sources/{source_id}")
async def delete_source(source_id: str):
    try:
        src_svc.delete_source(get_client(), source_id)
        return {"message": f"Source {source_id} deleted."}
    except Exception as e:
        return _error(e)


@app.get("/api/sources/{source_id}/describe")
async def describe_source(source_id: str):
    try:
        return src_svc.describe_source(get_client(), source_id)
    except Exception as e:
        return _error(e)


# ---------------------------------------------------------------------------
# Routes — Chat / Query
# ---------------------------------------------------------------------------
class QueryReq(BaseModel):
    query: str
    source_ids: Optional[list[str]] = None
    conversation_id: Optional[str] = None


@app.post("/api/notebooks/{notebook_id}/query")
async def query_notebook(notebook_id: str, req: QueryReq):
    try:
        return chat_svc.query(
            get_client(), notebook_id,
            query_text=req.query,
            source_ids=req.source_ids,
            conversation_id=req.conversation_id,
        )
    except Exception as e:
        return _error(e)


# ---------------------------------------------------------------------------
# Routes — Notes
# ---------------------------------------------------------------------------
@app.get("/api/notebooks/{notebook_id}/notes")
async def list_notes(notebook_id: str):
    try:
        return notes_svc.list_notes(get_client(), notebook_id)
    except Exception as e:
        return _error(e)


class CreateNoteReq(BaseModel):
    content: str
    title: Optional[str] = None


@app.post("/api/notebooks/{notebook_id}/notes")
async def create_note(notebook_id: str, req: CreateNoteReq):
    try:
        return notes_svc.create_note(get_client(), notebook_id, req.content, req.title)
    except Exception as e:
        return _error(e)


class UpdateNoteReq(BaseModel):
    content: Optional[str] = None
    title: Optional[str] = None


@app.put("/api/notebooks/{notebook_id}/notes/{note_id}")
async def update_note(notebook_id: str, note_id: str, req: UpdateNoteReq):
    try:
        return notes_svc.update_note(get_client(), notebook_id, note_id, req.content, req.title)
    except Exception as e:
        return _error(e)


@app.delete("/api/notebooks/{notebook_id}/notes/{note_id}")
async def delete_note(notebook_id: str, note_id: str):
    try:
        return notes_svc.delete_note(get_client(), notebook_id, note_id)
    except Exception as e:
        return _error(e)


# ---------------------------------------------------------------------------
# Routes — Studio
# ---------------------------------------------------------------------------
class CreateArtifactReq(BaseModel):
    artifact_type: str
    source_ids: Optional[list[str]] = None
    format: str = "deep_dive"
    language: str = "en"
    focus_prompt: str = ""
    title: str = "Mind Map"


@app.post("/api/notebooks/{notebook_id}/studio")
async def create_artifact(notebook_id: str, req: CreateArtifactReq):
    try:
        return studio_svc.create_artifact(
            get_client(), notebook_id,
            artifact_type=req.artifact_type,
            source_ids=req.source_ids,
            language=req.language,
            focus_prompt=req.focus_prompt,
            title=req.title,
        )
    except Exception as e:
        return _error(e)


@app.get("/api/notebooks/{notebook_id}/studio/status")
async def studio_status(notebook_id: str):
    try:
        return studio_svc.get_studio_status(get_client(), notebook_id)
    except Exception as e:
        return _error(e)


@app.delete("/api/notebooks/{notebook_id}/studio/{artifact_id}")
async def delete_artifact(notebook_id: str, artifact_id: str):
    try:
        return studio_svc.delete_artifact(get_client(), artifact_id, notebook_id)
    except Exception as e:
        return _error(e)


@app.get("/api/notebooks/{notebook_id}/download/{artifact_type}")
async def download_artifact(notebook_id: str, artifact_type: str, format: str = "json"):
    """Downloads an artifact and returns it as a file."""
    tmp_dir = tempfile.mkdtemp(prefix="nlm_download_")
    output_path = os.path.join(tmp_dir, f"download_{artifact_type}")
    
    try:
        client = get_client()
        # dl_svc routes to either download_sync or download_async
        if artifact_type in dl_svc.STREAMING_TYPES or artifact_type in dl_svc.INTERACTIVE_TYPES:
            # Requires async download but server.py handlers are async already so we await
            res = await dl_svc.download_async(
                client, notebook_id, artifact_type,
                output_path, output_format=format
            )
        else:
            # Sync wrapper
            res = dl_svc.download_sync(
                client, notebook_id, artifact_type,
                output_path, output_format=format
            )
        
        final_path = res["path"]
        return FileResponse(
            final_path, 
            filename=os.path.basename(final_path),
            media_type="application/octet-stream"
        )
    except Exception as e:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        return _error(e)


# ---------------------------------------------------------------------------
# Routes — Sharing
# ---------------------------------------------------------------------------
@app.get("/api/notebooks/{notebook_id}/sharing")
async def share_status(notebook_id: str):
    try:
        return share_svc.get_share_status(get_client(), notebook_id)
    except Exception as e:
        return _error(e)


class PublicAccessReq(BaseModel):
    is_public: bool


@app.put("/api/notebooks/{notebook_id}/sharing/public")
async def set_public_access(notebook_id: str, req: PublicAccessReq):
    try:
        return share_svc.set_public_access(get_client(), notebook_id, req.is_public)
    except Exception as e:
        return _error(e)


class InviteReq(BaseModel):
    email: str
    role: str = "viewer"


@app.post("/api/notebooks/{notebook_id}/sharing/invite")
async def invite_collaborator(notebook_id: str, req: InviteReq):
    try:
        return share_svc.invite_collaborator(get_client(), notebook_id, req.email, req.role)
    except Exception as e:
        return _error(e)


# ---------------------------------------------------------------------------
# Routes — Research
# ---------------------------------------------------------------------------
class ResearchReq(BaseModel):
    query: str
    source: str = "web"
    mode: str = "fast"


@app.post("/api/notebooks/{notebook_id}/research")
async def start_research(notebook_id: str, req: ResearchReq):
    try:
        return research_svc.start_research(
            get_client(), notebook_id,
            query=req.query, source=req.source, mode=req.mode,
        )
    except Exception as e:
        return _error(e)


@app.get("/api/notebooks/{notebook_id}/research/status")
async def research_status(notebook_id: str, task_id: Optional[str] = None):
    try:
        return research_svc.poll_research(get_client(), notebook_id, task_id=task_id)
    except Exception as e:
        return _error(e)


# ---------------------------------------------------------------------------
# Startup
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", 3000))
    print(f"\n🚀 NotebookLM Dashboard starting on http://localhost:{port}\n")
    uvicorn.run(app, host="0.0.0.0", port=port, log_level="info")
