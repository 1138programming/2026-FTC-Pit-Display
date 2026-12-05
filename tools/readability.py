"""Measure the English prose that ships with the pit display."""

import ast
from html import unescape
from pathlib import Path
import re
import subprocess

import textstat


ROOT = Path(__file__).resolve().parents[1]
textstat.set_lang("en_US")


def sentences(pieces):
    """Give standalone list items and table cells a sentence boundary."""
    result = []

    for piece in pieces:
        piece = re.sub(r"\s+", " ", piece).strip()

        if re.search(r"[A-Za-z]", piece):
            result.append(piece if piece.endswith((".", "!", "?")) else piece + ".")

    return " ".join(result)


def markdown_prose(source):
    """Read paragraphs, links, lists, and table cells. Skip headings and code."""
    source = re.sub(r"(?ms)^\s*```[^\n]*\n.*?^\s*```[ \t]*$", "", source)
    source = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", source)
    source = re.sub(r"`[^`\n]+`|<[^>]+>", "", source)
    pieces = []

    for line in source.splitlines():
        line = line.strip()

        if not line or line.startswith("#"):
            continue

        line = re.sub(r"^(?:\d+\.|[-*])\s+", "", line).replace("**", "")
        pieces.extend(line.strip("|").split("|") if line.startswith("|") else [line])

    return sentences(pieces)


def help_prose(source):
    """Read dialog hints, season help, and the messages shown under Last issue."""
    parts = []

    for dialog in re.findall(r"<dialog\b[^>]*>(.*?)</dialog>", source, re.S):
        for _, content in re.findall(r"<(p|small)\b[^>]*>(.*?)</\1>", dialog, re.S):
            parts.append(unescape(re.sub(r"<[^>]+>", "", content)))

    message = r"(?:\bdescription:|\brankingNotes:|new ApiError\(|this\.lastMessage =)"

    for match in re.finditer(message + r"\s*(['\"`])([^\n]*?)\1", source):
        parts.append(re.sub(r"\$\{[^}]*\}", "", match[2]))

    return sentences(parts)


def score(label, prose, limit):
    """Print one score and tell the caller whether the text meets its target."""
    grade = textstat.flesch_kincaid_grade(prose)
    print(f"{label}: grade {grade:.2f} (target {limit}, {textstat.lexicon_count(prose)} words)")
    return grade <= limit


def main():
    """Check each first-party document and return a failing exit code for a missed target."""
    # Include new files on a student's branch and skip Git's ignored work folders.
    listing = subprocess.check_output(
        ["git", "ls-files", "-coz", "--exclude-standard"], cwd=ROOT
    ).decode("utf-8").split("\0")
    passed = True

    for name in sorted(set(filter(None, listing))):
        if name == "LICENSE.md":
            continue

        path = ROOT / name

        if path.suffix.lower() not in {".md", ".html", ".js", ".cjs", ".mjs", ".ts", ".py"}:
            continue

        if not path.is_file():
            continue

        source = path.read_text(encoding="utf-8")

        if path.suffix.lower() == ".md":
            passed &= score(name, markdown_prose(source), 9 if name == "README.md" else 12)
            continue

        if path.suffix.lower() == ".py":
            doc_types = (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
            docs = [
                ast.get_docstring(node)
                for node in ast.walk(ast.parse(source))
                if isinstance(node, doc_types)
            ]

            if any(docs):
                passed &= score(name + " docstrings", sentences(filter(None, docs)), 12)

            continue

        if name == "pit-display.html":
            passed &= score(name + " help", help_prose(source), 12)

        comments = re.findall(r"^\s*/\*\*(.*?)\*/", source, re.M | re.S)

        if comments:
            descriptions = []

            for comment in comments:
                comment = re.sub(r"^[ \t]*\* ?", "", comment, flags=re.M)

                for part in re.split(r"\n(?=@)", comment):
                    part = part.strip()

                    if part.startswith("@param") and " - " in part:
                        part = part.split(" - ", 1)[1]
                    else:
                        part = re.sub(r"^@\w+(?:\s+\{.*\})?\s*", "", part)

                    descriptions.append(part)

            prose = sentences(descriptions)
            passed &= score(name + " JSDoc", prose, 12)

    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
