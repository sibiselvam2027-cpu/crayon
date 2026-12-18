# Incognito and Projects

Both modes are available from the signed-in home screen and the Chats sidebar. The public Studio and regular composer keep their existing routes.

## Incognito

The browser holds turns in memory until End chat, Escape, page exit or a session change. Closing cancels the browser request and ignores late results. It cannot recall a request already sent to a model. Each reply uses at most 12 recent complete pairs within 32,000 characters.

The authenticated endpoint checks the existing message limit and uses only the configured Gemini or free OpenRouter provider. It has no fallback to another provider. The provider receives messages and may retain them under its own policies. Crayon skips persisted chat requests, history, memory, uploads, tools, Telegram delivery and the agent pipeline. Only timestamps for rate limiting are held in process memory, grouped by account. Those counters reset on worker restart and are not shared across workers. Use the single-process private server or add a shared content-free quota before scaling.

## Projects

Create a project, open Project settings to set instructions, and use Add file to include a reference. On small screens these controls live under Chats & files. The first message creates a thread. New chat starts another thread in the same project. Select a file to download its original. Removing a source does not erase earlier answers that quoted it.

The current session owns all reads and writes. Project data and original files are encrypted with the existing web encryption key. Only text from the selected project goes into the model request. Recent turns stay in order. Long materials share a 42,000-character reference budget, with opening, relevant and ending excerpts. File content is untrusted. Both modes are text-only and cannot execute tools.

Each account can keep 20 projects. Each project supports 8 files of up to 1 MiB and 100,000 extracted characters each, 32 chats, 200 turns per chat and 400,000 conversation characters including space reserved for the next answer. Supported files include PDF, DOCX, XLSX, PPTX, TXT, Markdown, CSV, TSV and JSON. The document reader extracts text, without OCR, formula evaluation or layout guarantees. Use CSV for precise spreadsheet rows. PDFs must be unlocked and at most 100 pages.

## Run and verify

Install the updated integrated requirements and pytest. The private server creates web_projects and web_project_files on startup. Project deletion and account erasure cascade to originals. A source account with projects requires manual migration review before account consolidation. Keep the existing encryption key stable.

From the repository root run the following checks.

    node integrated/tests/spaces_ui.cjs
    python -m pytest -q integrated/tests/test_integration.py
    cd integrated/private
    python -m pytest -q test_spaces.py test_web_app.py test_account_merge.py

The isolated backend tests use SQLite, stub providers and synthetic users. Before release, test against disposable PostgreSQL and a configured provider. Verify that a private marker is absent from regular history, saved facts and Telegram. Upload a marker in project A, ask for it in a new chat there, then verify it is absent from project B and a second account. Verify file removal, downloads, revision conflicts and deletion.
