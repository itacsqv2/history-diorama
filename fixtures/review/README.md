# Fixture review file

`reviewed.json` is the review file (design 3.3, #152) for every build from a folder that is not an extracted snapshot: `npm run data:fixtures` and the tests' copies of `fixtures/raw/`. It is empty on purpose. Only a person reviews, and nothing in the fixtures is invented, so it gains an entry only when the owner has really checked a fixture event and adds it with `python -m pipeline.review --file fixtures/review/reviewed.json add <id> --events <fixture stage>/events.json ...`.

The tests that need entries write temporary review files. `.gitattributes` keeps the JSON's LF line ends, because the build requires its exact canonical bytes.
