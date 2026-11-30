#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Generate AlphaFold Server job lists without contacting the server."""

import argparse
import csv
import json
from pathlib import Path
import re
import sys


AA = frozenset("ACDEFGHIKLMNPQRSTVWY")
DNA = frozenset("ACGT")
IUPAC = {
    "A": "A", "C": "C", "G": "G", "T": "T", "R": "AG", "Y": "CT",
    "S": "CG", "W": "AT", "K": "GT", "M": "AC", "B": "CGT",
    "D": "AGT", "H": "ACT", "V": "ACG", "N": "ACGT",
}
COMPLEMENT = str.maketrans("ACGTRYSWKMBDHVN", "TGCAYRSWMKVHDBN")
MAX_BATCH = 100
MAX_TOKENS = 5000
DEFAULT_MOTIF_JOBS = 1000
MANIFEST_FIELDS = (
    "job_name", "json_file", "status", "target_id", "partner_id", "motif",
    "strand", "hit_start", "hit_end", "matched_sequence", "window_start", "window_end",
    "total_tokens",
)


def read_fasta(path, alphabet):
    records = {}
    record_id = None
    parts = []
    allowed = AA | {"*"} if alphabet is AA else alphabet

    def save_record():
        sequence = "".join(parts)
        if alphabet is AA:
            sequence = sequence.removesuffix("*")
            if "*" in sequence:
                raise ValueError(f"{path}: internal or repeated stop marker for {record_id!r}")
        if not sequence:
            raise ValueError(f"{path}: empty sequence for {record_id!r}")
        records[record_id] = sequence

    with path.open(encoding="utf-8-sig") as handle:
        for line_number, raw in enumerate(handle, 1):
            line = raw.strip()
            if not line or line.startswith(";"):
                continue
            if line.startswith(">"):
                if record_id is not None:
                    save_record()
                header = line[1:].split()
                if not header:
                    raise ValueError(f"{path}:{line_number}: missing FASTA ID")
                record_id = header[0]
                if record_id in records:
                    raise ValueError(f"{path}:{line_number}: duplicate FASTA ID {record_id!r}")
                parts = []
            else:
                if record_id is None:
                    raise ValueError(f"{path}:{line_number}: expected a FASTA header starting with >")
                if not line.isascii() or set(line.upper()) - allowed:
                    raise ValueError(f"{path}:{line_number}: invalid sequence characters for {record_id!r}")
                parts.append(line.upper())
    if record_id is not None:
        save_record()
    if not records:
        raise ValueError(f"{path}: no FASTA records")
    return records


def reverse_complement(sequence):
    return sequence.translate(COMPLEMENT)[::-1]


def motif_pattern(motif):
    pattern = "".join(f"[{IUPAC[base]}]" for base in motif)
    # Lookahead keeps overlapping matches without consuming their bases.
    return re.compile(f"(?={pattern})")


def compile_motifs(motifs, window_bp):
    result = {}
    for raw in motifs:
        motif = raw.strip().upper()
        if not raw.isascii() or not motif or set(motif) - IUPAC.keys():
            raise ValueError(f"invalid IUPAC DNA motif: {raw!r}")
        if len(motif) > window_bp:
            raise ValueError(f"motif {motif!r} is longer than --window-bp")
        if motif not in result:
            result[motif] = (motif_pattern(motif), motif_pattern(reverse_complement(motif)))
    return result


def motif_sites(sequence, motifs):
    for motif, (plus, minus) in motifs.items():
        forward = {match.start() for match in plus.finditer(sequence)}
        reverse = {match.start() for match in minus.finditer(sequence)}
        for start in sorted(forward | reverse):
            if start in forward:
                strand = "+/-" if start in reverse else "+"
            else:
                strand = "-"
            yield motif, start, start + len(motif), strand


def entity(key, sequence):
    return {key: {"sequence": sequence, "count": 1}}


def protein_candidates(partners):
    for partner_id, sequence in partners.items():
        yield [entity("proteinChain", sequence)], {"partner_id": partner_id}


def promoter_candidates(promoters, motifs, window_bp):
    for partner_id, sequence in promoters.items():
        for motif, start, end, strand in motif_sites(sequence, motifs):
            row = {
                "partner_id": partner_id, "motif": motif, "strand": strand,
                "hit_start": start + 1, "hit_end": end, "matched_sequence": sequence[start:end],
            }
            if len(sequence) < window_bp:
                yield [], dict(row, status="skipped_short_promoter")
                continue
            # Shift the window at sequence boundaries instead of padding with invented bases.
            left = min(max(start - (window_bp - len(motif)) // 2, 0), len(sequence) - window_bp)
            right = left + window_bp
            row.update(window_start=left + 1, window_end=right)
            window = sequence[left:right]
            if set(window) - DNA:
                yield [], dict(row, status="skipped_ambiguous_window")
                continue
            yield [
                entity("dnaSequence", window),
                entity("dnaSequence", reverse_complement(window)),
            ], row


def write_batch(output, number, jobs):
    with (output / f"jobs_{number:03d}.json").open("x", encoding="utf-8", newline="\n") as handle:
        json.dump(jobs, handle, indent=2)
        handle.write("\n")


def job_name(prefix, target_id, partner_id, number):
    def label(value):
        return re.sub(r"[^A-Za-z0-9]+", "-", value).strip("-") or "seq"

    suffix = f"{number:06d}"
    max_label = (49 - len(prefix) - len(suffix) - 3) // 2
    target = label(target_id)[:max_label].rstrip("-")
    partner = label(partner_id)[:max_label].rstrip("-")
    return f"{prefix}_{target}-{partner}-{suffix}"


def build_jobs(args, target_id, target, candidates):
    jobs, manifest = [], []
    windows = {}
    skipped = 0
    target_entity = entity("proteinChain", target)
    for entities, row in candidates:
        row["target_id"] = target_id
        manifest.append(row)
        if not entities:
            skipped += 1
            continue
        tokens = len(target) + sum(len(data["sequence"]) for chain in entities for data in chain.values())
        if tokens > MAX_TOKENS:
            raise ValueError(f"{row['partner_id']!r}: {tokens} tokens exceed the {MAX_TOKENS}-token job limit")
        window = None
        if "window_start" in row:
            window = (row["partner_id"], row["window_start"], row["window_end"])
        index = windows.get(window)
        if index is None:
            index = len(jobs)
            if args.max_jobs is not None and index >= args.max_jobs:
                raise ValueError(f"more than {args.max_jobs} jobs; narrow the search or increase --max-jobs")
            jobs.append({
                "name": job_name(args.prefix, target_id, row["partner_id"], index + 1),
                "modelSeeds": [], "sequences": [target_entity, *entities],
                "dialect": "alphafoldserver", "version": 1,
            })
            if window is not None:
                windows[window] = index
        row.update(
            job_name=jobs[index]["name"], json_file=f"jobs_{index // args.jobs_per_file + 1:03d}.json",
            status="ready", total_tokens=tokens,
        )
    return jobs, manifest, skipped


def write_jobs(args, jobs, rows):
    try:
        args.out.mkdir(parents=True, exist_ok=False)
    except FileExistsError as exc:
        raise ValueError(f"output path already exists: {args.out}; choose a new directory") from exc
    with (args.out / "jobs.tsv").open("x", encoding="utf-8", newline="") as handle:
        manifest = csv.DictWriter(handle, fieldnames=MANIFEST_FIELDS, delimiter="\t")
        manifest.writeheader()
        manifest.writerows(rows)
    batches = 0
    for start in range(0, len(jobs), args.jobs_per_file):
        batches += 1
        write_batch(args.out, batches, jobs[start:start + args.jobs_per_file])
    return batches


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="mode", required=True)
    ppi = subcommands.add_parser("ppi", help="pair a target protein with each candidate protein")
    motif = subcommands.add_parser("motif", help="pair a protein with promoter DNA motif windows")
    for command in (ppi, motif):
        command.add_argument("--target", type=Path, required=True, help="FASTA with exactly one protein")
        command.add_argument("--out", type=Path, required=True, help="new directory for job files and manifest")
        command.add_argument("--prefix", help="job name prefix; defaults to the subcommand name")
        command.add_argument("--jobs-per-file", type=int, default=MAX_BATCH, metavar="N",
                             help=f"jobs per JSON file (1-{MAX_BATCH}, default: {MAX_BATCH})")
        command.add_argument("--max-jobs", type=int,
                             help=f"job-count cap (default: {DEFAULT_MOTIF_JOBS} for motif, unlimited for ppi)")
    motif.set_defaults(max_jobs=DEFAULT_MOTIF_JOBS)
    ppi.add_argument("--partners", type=Path, required=True, help="candidate protein FASTA")
    motif.add_argument("--promoters", type=Path, required=True, help="promoter DNA FASTA")
    motif.add_argument("--motif", action="append", required=True, help="IUPAC DNA motif; repeat for multiple motifs")
    motif.add_argument("--window-bp", type=int, default=50, help="DNA window length (default: 50)")
    args = parser.parse_args(argv)
    if args.prefix is None:
        args.prefix = args.mode
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,29}", args.prefix):
        parser.error("--prefix must be 1-30 ASCII letters, digits, underscores or hyphens, starting alphanumeric")
    if not 1 <= args.jobs_per_file <= MAX_BATCH:
        parser.error(f"--jobs-per-file must be between 1 and {MAX_BATCH}")
    if args.max_jobs is not None and args.max_jobs < 1:
        parser.error("--max-jobs must be positive")
    try:
        targets = read_fasta(args.target, AA)
        if len(targets) != 1:
            raise ValueError("--target FASTA must contain exactly one protein")
        target_id, target = next(iter(targets.items()))
        if args.mode == "ppi":
            candidates = protein_candidates(read_fasta(args.partners, AA))
        else:
            if args.window_bp < 1:
                raise ValueError("--window-bp must be positive")
            motifs = compile_motifs(args.motif, args.window_bp)
            candidates = promoter_candidates(read_fasta(args.promoters, IUPAC.keys()), motifs, args.window_bp)
        jobs, rows, skipped = build_jobs(args, target_id, target, candidates)
        batches = write_jobs(args, jobs, rows)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    if not jobs:
        print(f"No jobs generated ({skipped} skipped hits). See {args.out / 'jobs.tsv'}.", file=sys.stderr)
        return 1
    print(f"Created {len(jobs)} jobs in {batches} JSON file(s); skipped {skipped} hits. Output: {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
