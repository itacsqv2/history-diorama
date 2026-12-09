"""Text normalisation, identical to `packages/schema/src/text.ts` (design 3.5, step 2; AC-25)."""

import re
import unicodedata

# C0 controls except tab and newline, DEL and C1 controls, bidirectional embedding, override and isolate characters.
FORBIDDEN = re.compile("[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]")


def has_forbidden_chars(s: str) -> bool:
    return FORBIDDEN.search(s) is not None


def normalize_text(s: str) -> str:
    """Remove forbidden characters, then apply NFC. Never HTML-escapes: an apostrophe stays `'`."""
    return unicodedata.normalize("NFC", FORBIDDEN.sub("", s))
