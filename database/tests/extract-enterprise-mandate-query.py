"""Extract the exact repository SQL for isolated qualification."""

from pathlib import Path
import re
import sys

root = Path(__file__).resolve().parents[2]

source = (
    root / "lib/enterprise-mandate-repository.ts"
).read_text(encoding="utf-8")

matches = re.findall(
    r"export const ENTERPRISE_MANDATE_LOOKUP_SQL\s*=\s*`(.*?)`\.trim\(\);",
    source,
    re.S
)

if len(matches) != 1:
    raise SystemExit("QUERY_EXTRACTION_FAILED")

query = matches[0].strip()

if (
    not query.startswith("SELECT")
    or "${" in query
    or ";" in query
    or set(re.findall(r"\$\d+", query))
    != {"$1", "$2", "$3", "$4"}
):
    raise SystemExit("QUERY_CONTRACT_INVALID")

sys.stdout.write(
    "PREPARE hbce_mandate_lookup(text,text,text,text) AS\n"
    + query + ";\n"
)
