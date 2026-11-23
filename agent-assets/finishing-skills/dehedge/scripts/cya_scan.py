#!/usr/bin/env python3
"""Flag fine-print language in text: hedges, disclaimers and cover-your-ass phrasing.

Usage:
    python cya_scan.py <file> [<file> ...]
    echo "text" | python cya_scan.py -
    python cya_scan.py --quiet <file>         # print only the hit count per file
    python cya_scan.py --skip-quotes <file>   # ignore "quoted" text and > blockquotes

Prints file:line:col, category and the matched phrase. Exits 1 if anything is
found, 0 if clean. HTML tags are ignored.

Each hit is a sentence to cut if it only protects the writer, or to rewrite as
a plain fact or instruction if it carries something the reader needs.
Attribution at the start of a sentence ("The vendor says...") and required
privacy or safety confirmations are fine.
"""
import argparse
import glob
import re
import sys

# Order matters: when two categories match the same span, the first one wins.
PATTERNS = {
    # Claims about the writer's own care: "fact-checked", "clearly labeled".
    "self-certification": (
        r"\bpublication[- ]safe\b|\bfact[- ]checked\b"
        r"|\b(?:are|is|were|was|been) (?:confirmed|verified)\b|\bverified against\b|\bgrounded in\b"
        r"|\bno (?:unsubstantiated|invented|fabricated)\b|\bdid(?:n't| not) (?:fabricate|invent|infer)\b"
        r"|\bwithout implying\b|\bclearly labell?ed\b|\bexplicitly (?:labell?ed|distinguished|marked)\b"
        r"|\bkept separate\b|\bmatch(?:es)? the official\b|\bnot just (?:the )?titles\b"
    ),
    # What the writer did or didn't check, test, watch or base things on.
    "writer-process": (
        r"\b(?:i|we) (?:could(?:n't| not)|can(?:'t|not)|was unable to|were unable to|have(?:n't| not)|did(?:n't| not)) "
        r"(?:independently )?(?:verif|confirm|locate|find|found|establish|watch|check|test|tri|review|run|validat)\w*"
        r"|\bnobody has (?:watched|tested|reviewed|verified|checked)\b"
        r"|\b(?:not|aren't|isn't|wasn't|weren't|haven't been|hasn't been|has not been|have not been) "
        r"(?:independently )?(?:verified|confirmed|checked|tested)(?: yet)?\b"
        r"|\bcannot (?:definitively |independently )?(?:confirm|verify)\b"
        r"|\bremains? (?:unverified|unconfirmed|to be (?:verified|confirmed))\b"
        r"|(?<![\w-])(?:unconfirmed|unverified|untested)(?![\w-])"
        r"|\bcould(?:n't| not) be (?:verified|confirmed|checked|determined)\b"
        r"|\bpending (?:verification|confirmation|review)\b|\bnot independently\b"
        r"|\bbased on (?:vendor statements|(?:the )?available information)\b"
        r"|\b(?:scheduler|description|program|abstract)[- ]based\b"
        r"|\bnot (?:from )?(?:video|recording|transcript)s?(?:[- ]reviewed)?\b|\bnot from watching\b"
        r"|\bre-?verif(?:y|ied) (?:if|when|later)\b|\bshould be re-?verified\b|\bunder different (?:titles|names)\b"
    ),
    # "Doesn't prove", "not a guarantee", "by itself": disclaiming what a fact means.
    "negative-proof": (
        r"\b(?:does(?:n't| not)|do(?:n't| not)|is(?:n't| not)) "
        r"(?:establish|prove|proof|necessarily mean|guarantee|constitute|confirm|mean|reflect what)\w*\b"
        r"|\bnot (?:proof|a guarantee|guaranteed|guarantees?)\b|\bby itself\b"
        r"|\bshould not be (?:construed|taken|interpreted|inferred)\b|\bcannot be used to infer\b"
        r"|\bverif(?:y|ies) [\w ]{0,20}only\b"
    ),
    # Exclusions nobody asked about: "It doesn't change billing or install drivers."
    # Needs a subject before the verb, so imperatives ("Don't install...") pass.
    "exclusion": (
        r"(?<=\w\s)(?:does|do|is|are)(?:n't| not) (?:change|apply|install|create|represent|reserve|bypass|run|make|reduce|delete)\w*\b"
        r"|\baren't (?:created|a |an )|\bisn't (?:a |an |part of)"
    ),
    # Results may vary: hedge words and weak verbs.
    "hedge": (
        r"\b(?-i:may)\b|\bmight\b|\bcould potentially\b|\bpossibly\b|\bpotentially\b"
        r"|\bappears? to\b|\bseems? to\b|\barguably\b|\breportedly\b|\ballegedly\b"
        r"|\bsomewhat\b|\bto some extent\b|\bin some cases\b"
        r"|\battempts? to\b|\bcan try to\b|\btries to\b|\baims to\b|\bcan help\b|\bhelps? (?:to )?ensure\b|\bto ensure desired\b"
    ),
    # Consult your doctor / restrictions apply.
    "gatekeeping": (
        r"\buse this (?:article|feature|guide|page) only if\b|\bconfirm (?:availability|that your)\b"
        r"|\bsupport contact\b|\bconsult (?:your|the|with)\b|\bcheck (?:the )?current (?:product )?documentation\b"
        r"|\bonly if (?:you|they|it)\b|\bunless you intend\b|\bdon't assume\b|\bdon't rely on\b"
    ),
    # Actor portrayal.
    "illustrative-label": r"(?<![\w/.-])(?:illustrative|hypothetical|for illustration)(?![\w-])",
    # Legal and honesty boilerplate.
    "boilerplate": (
        r"\bto the best of (?:our|my) knowledge\b|\bas far as (?:we|i) (?:can )?(?:tell|know)\b"
        r"|\bat the time of writing\b|\bas of now\b|\bit (?:should|must) be noted\b"
        r"|\bit is (?:important|worth) (?:to note|noting)\b|\bplease note\b|\bfor the avoidance of doubt\b"
        r"|\bnotwithstanding\b|\bsubject to change\b|\bno warranty\b|\bfor informational purposes\b"
        r"|\bto be (?:transparent|clear|honest)\b|\bfor transparency\b|\bhonestly\b|\bin the interest of accuracy\b"
    ),
    # Labels that grade the writer's confidence instead of stating facts.
    "confidence-label": (
        r"\bconfidence:|\bevidence label|\bscope note|\bstatus: pending|\bplausible but unverified"
        r"|\[description\]|\[video\]|\[transcript\]"
    ),
    "padding": (
        r"\bi hope (?:this|that) (?:helps|is helpful)\b|\b(?:please )?let me know if\b|\bi'?d be happy to\b"
        r"|\bfeel free to\b|\bjust wanted to\b|\brest assured\b|\bi apologi[sz]e\b"
    ),
}
COMPILED = [(name, re.compile(rx, re.IGNORECASE)) for name, rx in PATTERNS.items()]
TAG = re.compile(r"<[^>]+>")
QUOTED = re.compile(r"\"[^\"\n]*\"|\u201c[^\u201d\n]*\u201d")


def blank(match):
    return " " * len(match.group(0))


def scan(text, name, quiet=False, skip_quotes=False):
    hits = 0
    for n, line in enumerate(text.splitlines(), 1):
        if skip_quotes and line.lstrip().startswith(">"):
            continue
        clean = TAG.sub(blank, line)
        if skip_quotes:
            clean = QUOTED.sub(blank, clean)
        taken = []
        for cat, rx in COMPILED:
            for m in rx.finditer(clean):
                if any(m.start() < end and start < m.end() for start, end in taken):
                    continue
                taken.append((m.start(), m.end()))
                hits += 1
                if not quiet:
                    print(f'{name}:{n}:{m.start() + 1}  [{cat}]  "{m.group(0)}"')
    return hits


def main(argv=None):
    parser = argparse.ArgumentParser(description="Flag fine-print language in text.")
    parser.add_argument("files", nargs="*", default=["-"], help="files to scan; '-' reads stdin")
    parser.add_argument("-q", "--quiet", action="store_true", help="print only the hit count per file")
    parser.add_argument("--skip-quotes", action="store_true",
                        help='ignore "double-quoted" text and > blockquote lines (for scanning examples)')
    args = parser.parse_args(argv)

    total = 0
    paths = []
    for p in args.files:
        paths.extend(sorted(glob.glob(p)) or [p] if p != "-" else [p])
    for path in paths:
        if path == "-":
            text = sys.stdin.read()
        else:
            with open(path, encoding="utf-8", errors="replace") as f:
                text = f.read()
        hits = scan(text, path, quiet=args.quiet, skip_quotes=args.skip_quotes)
        if args.quiet:
            print(f"{path}: {hits}")
        total += hits
    print(f"\n{total} hit(s)." if total else "Clean: no fine print found.")
    return 1 if total else 0


if __name__ == "__main__":
    sys.exit(main())
