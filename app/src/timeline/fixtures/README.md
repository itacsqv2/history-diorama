# Timeline fixtures

`polities.changes.json` holds real border-change years for the timeline's red ticks. It is a test fixture. The app never imports it.

- **Content:** the 71 years from 1305 to 1700 (inclusive) of the spike's `spike/app/public/tiles/polities.changes.json`, unchanged and in the same order. Nothing was added or edited.
- **Source file:** 509 years, -3400 to 2025, SHA-256 `61805daab35d18a20a96c4fb8a3a38e2d65f4275df754e7c7a948afa07c1168b`. It is gitignored in the spike and was cut from the owner's local spike build.
- **How the spike built it:** `spike/pipeline/build_polities.py` read Cliopatria v0.2.2 (Seshat Global History Databank, https://github.com/Seshat-Global-History-Databank/cliopatria) and wrote the sorted set of every row's `FromYear` and `ToYear + 1` (see `spike/README.md`, "Rebuild the data").
- **Cut with:** `a.filter((y) => y >= 1300 && y <= 1700)`.

The file shape is documented in `docs/diorama/design.md` section 3.5. The production file comes from the polity pipeline (#6).
