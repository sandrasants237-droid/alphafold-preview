import csv
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
EXAMPLES = HERE / "examples"


class BatchCliTests(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name)
        self.output = self.root / "output folder"

    def fasta(self, name, text):
        path = self.root / name
        path.write_text(text, encoding="utf-8-sig")
        return path

    def run_cli(self, mode, *args, target=EXAMPLES / "target.fasta", code=0):
        result = subprocess.run(
            [sys.executable, "-X", "utf8", str(HERE / "af3_batch.py"), mode, "--target", str(target),
             "--out", str(self.output), *map(str, args)],
            capture_output=True, text=True, encoding="utf-8",
        )
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        return result

    def jobs(self, name="jobs_001.json"):
        return json.loads((self.output / name).read_text(encoding="utf-8"))

    def rows(self):
        with (self.output / "jobs.tsv").open(newline="", encoding="utf-8") as handle:
            return list(csv.DictReader(handle, delimiter="\t"))

    def test_ppi_default_splits_after_one_hundred_and_maps_candidates(self):
        partners = self.fasta("candidate proteins.fasta", "".join(
            f">candidate_{i} description\nmka\nva\n" for i in range(1, 102)
        ))
        self.run_cli("ppi", "--partners", partners, "--prefix", "Round-1")
        first, second = self.jobs(), self.jobs("jobs_002.json")
        self.assertEqual((len(first), len(second)), (100, 1))
        self.assertEqual(first[0], {
            "name": "Round-1_example-target-candidate-1-000001",
            "modelSeeds": [], "dialect": "alphafoldserver", "version": 1,
            "sequences": [
                {"proteinChain": {"sequence": "MKAELKTAQALEKYGKVAIDQL", "count": 1}},
                {"proteinChain": {"sequence": "MKAVA", "count": 1}},
            ],
        })
        rows = self.rows()
        self.assertEqual(len({row["job_name"] for row in rows}), 101)
        self.assertEqual((rows[-1]["partner_id"], rows[-1]["job_name"], rows[-1]["json_file"]),
                         ("candidate_101", second[0]["name"], "jobs_002.json"))
        self.assertTrue(all(row["total_tokens"] == "27" for row in rows))

    def test_motif_examples_generate_two_fifty_base_duplexes(self):
        self.run_cli("motif", "--promoters", EXAMPLES / "promoters.fasta",
                     "--motif", "CACGTG", "--motif", "TTGACY")
        jobs = self.jobs()
        rows = self.rows()
        self.assertEqual([(r["partner_id"], r["motif"], r["strand"]) for r in rows], [
            ("example_promoter_a", "CACGTG", "+/-"),
            ("example_promoter_b", "TTGACY", "+"),
        ])
        self.assertEqual(len(jobs), 2)
        for job in jobs:
            forward, reverse = [entity["dnaSequence"] for entity in job["sequences"][1:]]
            self.assertEqual(len(forward["sequence"]), 50)
            self.assertEqual(reverse["sequence"], forward["sequence"][::-1].translate(
                str.maketrans("TGCA", "ACGT")))
            self.assertEqual((forward["count"], reverse["count"]), (1, 1))

    def test_3000bp_promoter_and_strand_coordinates_at_edges(self):
        sequence = "TTGACC" + "A" * 2982 + "CACGTG" + "AGTCAA"
        promoters = self.fasta("\u542f\u52a8\u5b50.fasta", f">promoter\n{sequence}\n")
        self.run_cli("motif", "--promoters", promoters, "--motif", "TTGACY",
                     "--motif", "CACGTG", "--jobs-per-file", 1)
        fields = ("motif", "strand", "hit_start", "hit_end", "window_start", "window_end", "matched_sequence")
        rows = self.rows()
        self.assertEqual([tuple(row[key] for key in fields) for row in rows], [
            ("TTGACY", "+", "1", "6", "1", "50", "TTGACC"),
            ("TTGACY", "-", "2995", "3000", "2951", "3000", "AGTCAA"),
            ("CACGTG", "+/-", "2989", "2994", "2951", "3000", "CACGTG"),
        ])
        second = self.jobs("jobs_002.json")[0]
        self.assertEqual(second["sequences"][1]["dnaSequence"]["sequence"], sequence[-50:])
        self.assertEqual([r["job_name"] for r in rows[1:]], [second["name"]] * 2)
        self.assertEqual([r["json_file"] for r in rows[1:]], ["jobs_002.json"] * 2)
        self.assertFalse((self.output / "jobs_003.json").exists())

    def test_overlapping_hits_and_duplicate_motifs(self):
        promoters = self.fasta("overlap.fasta", ">overlap\nGAAAAG\n")
        self.run_cli("motif", "--promoters", promoters, "--window-bp", 5,
                     "--motif", "aaa", "--motif", "AAA")
        self.assertEqual([row["hit_start"] for row in self.rows()], ["2", "3"])
        self.assertEqual(len(self.jobs()), 2)

    def test_ambiguous_and_short_windows_are_reported_without_empty_json(self):
        promoters = self.fasta("skips.fasta", ">ambiguous\nNCACGTGA\n>short\nCACGTG\n>no_hit\nCNCGTGAA\n")
        result = self.run_cli("motif", "--promoters", promoters, "--window-bp", 8,
                              "--motif", "CACGTG", code=1)
        self.assertIn("No jobs generated (2 skipped hits)", result.stderr)
        self.assertEqual(list(self.output.glob("*.json")), [])
        self.assertEqual([(r["partner_id"], r["status"], r["job_name"]) for r in self.rows()], [
            ("ambiguous", "skipped_ambiguous_window", ""),
            ("short", "skipped_short_promoter", ""),
        ])

    def test_no_hits_produces_header_only_manifest(self):
        promoters = self.fasta("unmatched.fasta", ">unmatched\nAAAAAAAAAA\n")
        self.run_cli("motif", "--promoters", promoters, "--motif", "CACGTG", code=1)
        self.assertEqual(self.rows(), [])
        self.assertEqual([p.name for p in self.output.iterdir()], ["jobs.tsv"])

    def test_invalid_inputs_fail_before_writing_outputs(self):
        partners = self.fasta("duplicates.fasta", ">same one\nMAK\n>same two\nMAK\n")
        invalid = self.fasta("invalid.fasta", ">bad\nMK*VA\n")
        for args, options, message in [
            (("ppi", "--partners", partners), {}, "duplicate FASTA ID"),
            (("ppi", "--partners", invalid), {}, "internal or repeated stop marker"),
            (("ppi", "--partners", partners), {"target": EXAMPLES / "candidates.fasta"}, "exactly one"),
            (("ppi", "--partners", partners, "--jobs-per-file", 101), {}, "between 1 and 100"),
            (("motif", "--promoters", partners, "--motif", "A{2}"), {}, "invalid IUPAC"),
            (("motif", "--promoters", partners, "--motif", "CACGTG", "--window-bp", 5), {}, "longer"),
        ]:
            with self.subTest(args=args, options=options):
                self.assertIn(message, self.run_cli(*args, code=2, **options).stderr)
                self.assertFalse(self.output.exists())

    def test_normalizes_terminal_stop_and_bounds_ascii_names(self):
        partners = self.fasta("candidate.fasta", ">candidate_long_name_with_version.123\n;comment\nMKAA*\n")
        self.run_cli("ppi", "--partners", partners, "--prefix", "p" * 30)
        job = self.jobs()[0]
        self.assertEqual(job["sequences"][1]["proteinChain"]["sequence"], "MKAA")
        self.assertLessEqual(len(job["name"]), 49)
        self.assertRegex(job["name"], r"^[A-Za-z0-9_-]+$")
        self.assertEqual(self.rows()[0]["partner_id"], "candidate_long_name_with_version.123")

    def test_oversize_task_and_job_cap_fail_before_writing(self):
        partners = self.fasta("too_long.fasta", ">ok\nMAKA\n>too_long\n" + "M" * 5000 + "\n")
        self.assertIn("exceed the 5000-token job limit",
                      self.run_cli("ppi", "--partners", partners, code=2).stderr)
        self.assertFalse(self.output.exists())
        self.assertIn("more than 1 jobs",
                      self.run_cli("motif", "--promoters", EXAMPLES / "promoters.fasta",
                                   "--motif", "CACGTG", "--motif", "TTGACY", "--max-jobs", 1, code=2).stderr)
        self.assertFalse(self.output.exists())

    def test_existing_output_is_not_overwritten(self):
        partners = EXAMPLES / "candidates.fasta"
        self.run_cli("ppi", "--partners", partners)
        existing = self.jobs()
        result = self.run_cli("ppi", "--partners", partners, "--prefix", "new", code=2)
        self.assertIn("output path already exists", result.stderr)
        self.assertEqual(self.jobs(), existing)


if __name__ == "__main__":
    unittest.main()
