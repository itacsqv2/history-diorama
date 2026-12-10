"""The last step of every write-aside-then-rename: `os.replace`, retried while Windows holds the file.

On Windows an antivirus scanner or the search indexer can open a just-written file for a moment, and
`os.replace` then fails with PermissionError (WinError 5, access denied). The rename is retried up to
`TRIES` times with a short, growing pause (50 to 200 ms), then the last error is raised.
"""

import os
import time

TRIES = 10
DELAYS = (0.05, 0.1, 0.15, 0.2)


def replace(src, dest, *, tries: int = TRIES, sleep=time.sleep) -> None:
    for attempt in range(1, tries + 1):
        try:
            os.replace(src, dest)
            return
        except PermissionError:
            if attempt == tries:
                raise
            sleep(DELAYS[min(attempt, len(DELAYS)) - 1])
