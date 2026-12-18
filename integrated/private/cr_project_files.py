"""Bounded, local text extraction for project reference material."""
import base64
import io
import os
from pathlib import Path
import subprocess
import sys
import threading

MAX_BYTES = 1_048_576
MAX_CHARS = 100_000
DOCUMENTS = {'.pdf', '.docx', '.xlsx', '.pptx'}
PLAIN = {'.txt', '.md', '.csv', '.tsv', '.json'}
_readers = threading.BoundedSemaphore(2)


def _document(ext, data):
    if ext == '.pdf':
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted or len(reader.pages) > 100:
            raise ValueError()
        parts = []
        size = 0
        for page in reader.pages:
            part = page.extract_text() or ''
            parts.append(part)
            size += len(part)
            if size > MAX_CHARS:
                raise ValueError()
        return '\n'.join(parts)
    from cr_media import readable_text
    text = readable_text(data, '', 'file' + ext)
    # The office reader prepends a notice and XML member names.
    import re
    if not text or not re.sub(r'(?m)^.*\.xml:\s*$', '', text.partition('\n')[2]).strip():
        raise ValueError()
    return text


def extract(name, encoded):
    from cr_isolated_chat import checked
    ext = Path(name).suffix.lower()
    if ext not in PLAIN | DOCUMENTS or any(c in name for c in '/\\\r\n'):
        raise ValueError('Choose a supported document with a simple filename.')
    if not isinstance(encoded, str) or len(encoded) > 1398104:
        raise ValueError('Choose a file up to 1 MiB.')
    try:
        data = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise ValueError('Invalid file data.') from None
    if not 0 < len(data) <= MAX_BYTES:
        raise ValueError('Choose a non-empty file up to 1 MiB.')
    if not _readers.acquire(blocking=False):
        raise ValueError('Another file is being read. Please try again.')
    try:
        if ext in PLAIN:
            text = data.decode('utf-8-sig')
        else:
            # Pass bytes on stdin, never through a shell, temp file or network API.
            child = subprocess.run([sys.executable, os.path.abspath(__file__), ext],
                                   input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                   timeout=10, check=True)
            text = child.stdout.decode('utf-8')
    except (UnicodeError, subprocess.SubprocessError, OSError):
        raise ValueError('Cannot read this file. Use UTF-8 text or an unlocked text document up to 100,000 characters.') from None
    finally:
        _readers.release()
    if not text.strip() or len(text) > MAX_CHARS or '\x00' in text:
        raise ValueError('Use a document with 1 to 100,000 readable characters.')
    return checked(text, MAX_CHARS), len(data)


if __name__ == '__main__':
    if sys.platform.startswith('linux'):
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (384 << 20, 384 << 20))
        resource.setrlimit(resource.RLIMIT_CPU, (7, 7))
    suffix = sys.argv[1]
    if suffix not in DOCUMENTS:
        sys.exit(1)
    output = _document(suffix, sys.stdin.buffer.read(MAX_BYTES + 1))
    if len(output) > MAX_CHARS:
        sys.exit(1)
    sys.stdout.buffer.write(output.encode('utf-8'))
